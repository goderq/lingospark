const assert = require('node:assert/strict');
const path = require('node:path');
const load = require('./load-data.cjs');
const reply = load(path.join(__dirname, '../src/utils/tutorReply'));
const { keyboardOverlap } = load(path.join(__dirname, '../src/utils/keyboardLayout'));
const { createVoiceEndpoint, isVoiceInterruption } = load(path.join(__dirname, '../src/utils/voiceCall'));
const { firstSpokenSentence } = load(path.join(__dirname, '../src/utils/voiceCoachReply'));
const endpoint = createVoiceEndpoint();
for (let i = 0; i < 5; i++) assert.equal(endpoint(0.24, 100), null);
for (let i = 0; i < 9; i++) assert.equal(endpoint(0.01, 100), null);
assert.equal(endpoint(0.2, 100), null, 'speech resumed before the pause threshold');
for (let i = 0; i < 9; i++) assert.equal(endpoint(0.01, 100), null);
assert.deepEqual(endpoint(0.01, 100), { type: 'turn', trailingMs: 1000 });
assert.deepEqual(createVoiceEndpoint()(0.015, 14000), { type: 'idle' });
assert.equal(isVoiceInterruption('do you like football', 'So do you like football?'), false);
assert.equal(isVoiceInterruption('Do you love football?', 'So do you like football?'), false);
assert.equal(isVoiceInterruption('Let me change the subject', 'So do you like football?'), true);
assert.equal(isVoiceInterruption('Wait!', 'So do you like football?'), true);
assert.equal(firstSpokenSentence('You can ask Dr. Brown. Would you like that?'), 'You can ask Dr. Brown.');
assert.equal(firstSpokenSentence('This is not finished'), null);
assert.equal(firstSpokenSentence('Давай поговорим. Here is the plan.'), null);
const messages = [{ id: 'a', role: 'assistant', content: 'Hi! How are you?' }, { role: 'user', content: 'what' }];
assert.equal(reply.tutorReplyLanguage(messages), 'english');
assert.ok(reply.findTutorReplyProblems({ reply: 'Привет! Как дела?', messages }).includes('reply must be in English'));
assert.ok(reply.findTutorReplyProblems({ reply: 'Hi! How are you?', messages }).some(item => item.includes('repeats')));
assert.ok(reply.findTutorReplyProblems({ reply: 'Hi! How are you?', messages: [{ id: 'welcome-1', role: 'assistant', content: 'Hi! How are you?' }, { role: 'user', content: 'hi' }] }).some(item => item.includes('repeats')), 'English opening questions must not be repeated');
assert.ok(reply.findTutorReplyProblems({ reply: 'Hello! What is your name?', messages }).some(item => item.includes('clarify')));
assert.deepEqual(reply.findTutorReplyProblems({ reply: 'Hi! How are you?', messages: [messages[0], { role: 'user', content: 'Could you repeat that, please?' }] }), [], 'an explicitly requested repetition is legitimate');
assert.deepEqual(reply.findTutorReplyProblems({ reply: 'Как дела?', messages: [messages[0], { role: 'user', kind: 'command', action: 'translate', content: 'How are you?' }], dialogueMode: 'story' }), [], 'a translation does not have to continue the story');
assert.deepEqual(reply.findTutorReplyProblems({ reply: 'I was asking how you feel today. Are you happy or tired?', messages }), []);
assert.equal(reply.tutorReplyLanguage([{ role: 'user', content: 'Переведи ответ на русский' }]), 'bilingual');
assert.equal(reply.tutorReplyLanguage([{ role: 'user', kind: 'command', action: 'retry', content: 'Ответь иначе. Старый ответ: Привет' }]), 'english');
assert.equal(reply.tutorReplyLanguage([{ role: 'user', kind: 'command', action: 'translate', content: 'Переведи' }]), 'russian');
assert.ok(reply.findTutorReplyProblems({ reply: 'Choose tea or coffee. Which one do you prefer?', messages: [{ role: 'assistant', content: 'I have two drinks. Which one do you prefer?' }, { role: 'user', content: 'tea' }] }).some(item => item.includes('repeats')));
const frame = { x: 0, y: 59, width: 390, height: 751 };
assert.equal(keyboardOverlap(frame, { height: 320, screenY: 524 }), 286, 'safe area origin must be included');
assert.equal(keyboardOverlap(frame, { height: 320, screenY: 844 }), 0, 'keyboard moved offscreen');
assert.equal(keyboardOverlap(frame, { height: 0, screenY: 524 }), 0);
assert.equal(keyboardOverlap({ ...frame, height: 465 }, { height: 320, screenY: 524 }), 0, 'a resized Android window must not subtract keyboard height twice');
assert.equal(keyboardOverlap(frame, { height: 320, screenY: 524, screenX: 500, width: 200 }), 0);

// Real service and budgeting with only native files/storage/engine replaced.
const { serviceLoad, nativeCalls, outputs, storage } = require('./mock-local-ai.cjs')();
async function main() {
  let repairs = 0;
  await assert.rejects(reply.generateTutorReply({ messages, generate: async () => ({ text: 'Привет! Как дела?' }), repair: async () => { repairs++; return { text: 'Привет! Как дела?' }; } }), { code: 'TUTOR_REPLY_INVALID' });
  assert.equal(repairs, 1, 'repair must be bounded and checked again');
  const validBeforeRewrite = 'I meant to ask how you feel today. Are you tired or excited?';
  assert.equal((await reply.generateTutorReply({
    messages, qualityMode: true,
    generate: async () => ({ text: validBeforeRewrite }),
    repair: async () => ({ text: 'Hi! How are you?' }),
  })).text, validBeforeRewrite, 'an optional rewrite must not discard a valid original');
  const controller = new AbortController();
  await assert.rejects(reply.generateTutorReply({ messages, signal: controller.signal, generate: async () => { controller.abort(); return { text: 'A cancelled reply.' }; }, repair: async () => { throw Error('must not repair after cancellation'); } }), { name: 'AbortError' });
  const ai = serviceLoad('src/services/localAi.js');
  await Promise.all([ai.saveTutorSession({ id: 'first' }), ai.saveTutorSession({ id: 'second' })]);
  assert.deepEqual((await ai.loadTutorSessions()).map(session => session.id).sort(), ['first', 'second']);
  await Promise.all([ai.deleteTutorSession('first'), ai.saveTutorSession({ id: 'third' })]);
  assert.deepEqual((await ai.loadTutorSessions()).map(session => session.id).sort(), ['second', 'third']);
  await Promise.all([ai.saveTutorSession({ id: 'fourth' }), ai.clearTutorSessions()]);
  assert.deepEqual(await ai.loadTutorSessions(), []);
  const historyKey = '@lingospark/ai-tutor-sessions-v1';
  storage.set(historyKey, 'unreadable data');
  await assert.rejects(ai.saveTutorSession({ id: 'must-not-overwrite' }));
  assert.equal(storage.get(historyKey), 'unreadable data');
  await ai.clearTutorSessions();
  await ai.saveTutorSession({ id: 'after-error' });
  assert.equal((await ai.loadTutorSessions())[0].id, 'after-error');
  const screenshotMessages = [
    { id: 'welcome-shot', role: 'assistant', content: 'Hi! I’m Lingo. Let’s speak English. What would you like to talk about today?' },
    { id: 'user-hi', role: 'user', kind: 'message', content: 'hi' },
  ];
  const gemmaOpeningArgs = { model: ai.AI_MODELS.find(model => model.family === 'gemma'), level: 'A2', topic: 'Свободный разговор' };
  const nativeBeforeGreeting = nativeCalls.length;
  const greeting = await ai.completeTutorMessage({ ...gemmaOpeningArgs, messages: screenshotMessages });
  assert.equal(greeting.quality.source, 'local-opening');
  assert.match(greeting.text, /What do you like to do/);
  assert.equal(nativeCalls.length, nativeBeforeGreeting, 'short first greetings should bypass inference');
  assert.deepEqual(reply.findTutorReplyProblems({ messages: screenshotMessages, reply: 'Hi! Have you read a good book lately?' }), []);
  assert.ok(reply.findTutorReplyProblems({ messages: screenshotMessages, reply: 'Hi!' }).some(reason => /without continuing/.test(reason)));
  assert.ok(reply.findTutorReplyProblems({ messages: screenshotMessages, reply: screenshotMessages[0].content }).some(reason => /repeats/.test(reason)));
  assert.equal(reply.openingQuestionForGreeting({ ...gemmaOpeningArgs, messages: screenshotMessages, dialogueMode: 'roleplay' }), null);
  assert.equal(reply.openingQuestionForGreeting({ ...gemmaOpeningArgs, messages: screenshotMessages, courseContext: 'Speak about an assignment.' }), null);
  assert.equal(reply.openingQuestionForGreeting({ ...gemmaOpeningArgs, messages: [screenshotMessages[0], { role: 'user', content: 'Hi, can you help me?' }] }), null);
  const duplicateOpening = [{ ...screenshotMessages[0], content: greeting.text }, screenshotMessages[1]];
  assert.notEqual((await ai.completeTutorMessage({ ...gemmaOpeningArgs, messages: duplicateOpening })).text, greeting.text);
  const abortedOpening = new AbortController();
  abortedOpening.abort();
  await assert.rejects(ai.completeTutorMessage({ ...gemmaOpeningArgs, messages: screenshotMessages, signal: abortedOpening.signal }), { name: 'AbortError' });
  outputs.push('I enjoy cooking too. What do you like to cook?');
  const followUp = await ai.completeTutorMessage({ ...gemmaOpeningArgs, messages: [
    ...screenshotMessages, { id: 'assistant-opening', role: 'assistant', content: greeting.text },
    { role: 'user', content: 'I enjoy cooking.' },
  ] });
  assert.equal(followUp.quality.source, 'model');
  assert.match(nativeCalls.at(-1).messages.map(message => message.content).join(' '), /What do you like to do/);
  for (const model of ai.AI_MODELS) for (const level of ['A1', 'A2', 'B1', 'B2', 'C1']) {
    const tokens = [], stages = [];
    outputs.push('Привет! Как дела?', 'Would you like to talk about food or travel?');
    const result = await ai.completeTutorMessage({ model, level, topic: 'Свободный разговор', messages: [{ id: 'welcome-1', role: 'assistant', content: 'Привет! Я преподаватель.' }, { role: 'user', content: 'I would like to practise English.' }], onToken: text => tokens.push(text), onStatus: status => stages.push(status) });
    assert.equal(result.text, 'Would you like to talk about food or travel?');
    assert.deepEqual(tokens, [result.text], 'unvalidated draft must never be streamed to the screen');
    assert.deepEqual(stages, ['thinking', 'checking', 'rewriting']);
    const generation = nativeCalls.at(-2);
    assert.equal(generation.jinja, true);
    assert.ok(generation.stop.includes(model.family === 'llama' ? '<|eot_id|>' : model.family === 'gemma' ? '<end_of_turn>' : '<|im_end|>'));
    if (model.family === 'gemma') assert.ok(!generation.messages.some(item => item.role === 'system'), 'Gemma must receive folded instructions');
    assert.ok(generation.messages[0].content.includes('REQUIRED: Reply in English only'), 'language rule must survive small-context budgeting');
    assert.ok(!generation.messages.some(item => item.role === 'assistant' && item.content.includes('Привет! Я преподаватель.')), 'Russian onboarding must not become a conversation example');
    assert.ok(!result.quality.confidence, 'presence of grammar notes is not proof of accuracy');
  }
  outputs.push('Hi! How are you?', 'I mean: how do you feel today?');
  const clarified = await ai.completeTutorMessage({ model: ai.AI_MODELS[0], level: 'A2', topic: 'Свободный разговор', messages });
  assert.equal(clarified.text, 'I mean: how do you feel today?');
  const gemma = ai.AI_MODELS.find(model => model.family === 'gemma');
  const { greetingJourney } = load(path.join(__dirname, '../src/data/learningJourney'));
  const opening = { role: 'assistant', content: "Hi! My name is Sam. Can you tell me your name?" };
  const course = { model: gemma, level: 'A1', topic: greetingJourney.ai.topic, courseContext: greetingJourney.ai.instruction };
  outputs.push('Hello!', 'What should I call you?');
  assert.equal((await ai.completeTutorMessage({ ...course, messages: [opening, { role: 'user', content: 'привет' }] })).text, 'What should I call you?');
  const introduction = [opening, { role: 'user', content: 'hi my name anna' }];
  assert.ok(reply.findTutorReplyProblems({ messages: introduction, reply: 'May I ask your name?' }).includes('asks for the learner name already given'));
  assert.deepEqual(reply.findTutorReplyProblems({ messages: introduction, reply: 'Nice to meet you, Anna! This is my friend Mia.' }), []);
  outputs.push('Hi Anna! My name is Sam. What is your name?', 'Nice to meet you, Anna. This is my friend Mia. Do you know her?');
  const continued = await ai.completeTutorMessage({ ...course, messages: introduction });
  assert.match(continued.text, /my friend Mia/);
  for (const call of nativeCalls.slice(-2)) {
    assert.match(call.messages[0].content, /The learner already gave their name/);
    assert.match(call.messages[0].content, /friend Mia/);
  }
  assert.ok(!reply.findTutorReplyProblems({ messages: introduction, reply: 'What is your friend’s name?' }).includes('asks for the learner name already given'));
  const comparison = load(path.join(__dirname, '../src/utils/tutorComparison'));
  const targets = comparison.tutorComparisonModels.map(id => ai.AI_MODELS.find(model => model.id === id));
  const sampleReplies = [
    'Sounds fun! Do you all meet at the same park every Saturday?',
    'Great. Do you need a single ticket or a return?',
    'I mean: do you play in organized games against other teams?',
  ];
  let elapsed = 0;
  const callsBeforeComparison = nativeCalls.length;
  const settingsBefore = await ai.getActiveModelId();
  for (const model of targets) outputs.push(...sampleReplies);
  const report = await comparison.runTutorComparison({
    models: targets, loadModel: ai.loadModel, completeTutorMessage: ai.completeTutorMessage, clock: () => elapsed += 50,
  });
  assert.deepEqual(report.map(item => item.modelId), comparison.tutorComparisonModels);
  assert.deepEqual(report[0].cases.map(item => item.id), report[1].cases.map(item => item.id));
  assert.ok(report.flatMap(item => item.cases).every(item => item.reply && item.durationMs === 50 && item.source === 'model'));
  assert.equal(await ai.getActiveModelId(), settingsBefore, 'comparison does not change the learner’s selection');
  const requests = nativeCalls.slice(callsBeforeComparison);
  assert.equal(requests.length, 6);
  for (const [index, call] of requests.entries()) {
    const scenario = comparison.tutorComparisonCases[index % 3];
    const first = call.messages[0].content;
    assert.ok(first.length < 800 && call.n_predict <= 120, 'ordinary chat should have compact instructions and a short output budget');
    assert.ok(first.includes(scenario.messages[1].content), 'short replies must include the previous question');
    assert.ok(!first.includes('Grammar reference:'), 'ordinary chat must not inject grammar handouts');
    assert.ok(call.messages.some(item => item.content.includes(scenario.messages[0].content)), 'keep the first learner detail in the prompt');
  }

  const reportedReplies = [
    ['Football can be very social.', 'You can buy tickets at train stations.', ''],
    ['That’s great! It’s fun to play football with friends. 😊', 'Okay.',
      'That’s a good question! I like football, but I only play at weekends.\n\nDo you like football too?'],
  ];
  for (const modelReplies of reportedReplies) {
    for (const draft of modelReplies) outputs.push(draft, draft);
  }
  const recovered = await comparison.runTutorComparison({
    models: targets, loadModel: ai.loadModel, completeTutorMessage: ai.completeTutorMessage, clock: () => elapsed += 50,
  });
  for (const model of recovered) {
    const [detail, yes, clarify] = model.cases;
    assert.match(detail.reply, /where.*your friends.*football/i);
    assert.match(yes.reply, /morning train to York.*single or a return ticket/i);
    assert.match(clarify.reply, /organized matches against other teams/i);
    assert.ok(model.cases.every(item => item.source === 'context-recovery' && item.rewritten === false));
  }
  const [footballCase, trainCase, leagueCase] = comparison.tutorComparisonCases;
  const turn = load(path.join(__dirname, '../src/utils/tutorTurn'));
  assert.equal(turn.tutorTurn([footballCase.messages[0], { role: 'assistant', content: 'Do you play tennis with friends?' }, footballCase.messages[2]]), null);
  assert.equal(turn.tutorTurn([trainCase.messages[0], { role: 'assistant', content: 'Would you prefer not to take the morning train?' }, trainCase.messages[2]]), null);
  const returnTicket = [{ role: 'user', content: 'I need a return train ticket to York.' }, ...trainCase.messages.slice(1)];
  assert.ok(reply.findTutorReplyProblems({ reply: sampleReplies[1], messages: returnTicket }).length);
  assert.match(turn.tutorTurn(returnTicket).replies[0], /window seat/);
  assert.ok(reply.findTutorReplyProblems({ reply: reportedReplies[1][2], messages: leagueCase.messages }).some(problem => problem.includes('personal fact')));

  const footballHistory = [{ role: 'user', content: 'I play football on Saturdays.' }];
  for (let index = 0; index < 5; index++) {
    footballHistory.push({ role: 'assistant', content: 'What else do you enjoy?' }, { role: 'user', content: 'A few other things.' });
  }
  footballHistory.push({ role: 'assistant', content: 'Do you play with friends or with a team?' }, { role: 'user', content: 'With friends.' });
  outputs.push('Do you and your friends meet every Saturday?');
  await ai.completeTutorMessage({ ...gemmaOpeningArgs, messages: footballHistory });
  const compactMessages = nativeCalls.at(-1).messages;
  assert.match(compactMessages[0].content, /Earlier learner facts.*I play football on Saturdays/);
  assert.ok(compactMessages.length <= 6, 'keep the native window bounded');
  outputs.push('Use the base verb after did. Say: “Did you go?”');
  await ai.completeTutorMessage({ ...gemmaOpeningArgs, messages: [{ role: 'user', content: 'Could you explain why “did you went” is wrong?' }] });
  assert.ok(nativeCalls.at(-1).messages[0].content.includes('Grammar reference:'), 'explicit grammar help retains a relevant reference');
  assert.deepEqual(reply.findTutorReplyProblems({ messages: [
    { role: 'assistant', content: 'What do you like to do in your free time?' }, { role: 'user', content: 'What?' },
  ], reply: 'What do you like to do after school or work?' }), [], 'allow a genuine but lexically similar clarification');

  const stoppedComparison = new AbortController();
  await assert.rejects(comparison.runTutorComparison({
    models: targets, signal: stoppedComparison.signal, loadModel: async () => stoppedComparison.abort(),
    completeTutorMessage: () => { throw Error('should not start a turn after cancellation'); },
  }), { name: 'AbortError' });
  const source = 'Okay! What do you think about the weather?';
  const wrongTranslation = source + '\nThe translation is: ' + source;
  const translation = 'Хорошо! Что ты думаешь о погоде?';
  const translationArgs = {
    model: ai.AI_MODELS.find(model => model.family === 'gemma'),
    level: 'A2',
    topic: 'Свободный разговор',
    dialogueMode: 'story',
    messages: [{ role: 'assistant', content: 'Unrelated chat history.' }, { role: 'user', kind: 'command', action: 'translate', content: source, translationSource: source }],
  };
  outputs.push(wrongTranslation, translation);
  const translated = await ai.completeTutorMessage(translationArgs);
  assert.equal(translated.text, translation);
  for (const call of nativeCalls.slice(-2)) {
    assert.match(call.messages.map(item => item.content).join('\n'), /Output only the Russian translation/);
    assert.ok(call.messages.at(-1).content.includes(['BEGIN SOURCE', source, 'END SOURCE'].join('\n')));
    assert.ok(!call.messages.some(item => item.content.includes('Unrelated chat history.')));
  }
  outputs.push(wrongTranslation, wrongTranslation);
  await assert.rejects(ai.completeTutorMessage(translationArgs), /не выдала перевод на русский/);
  const openingSource = 'Let’s start with something easy. What do you like to do in your free time?';
  const wrongOpeningTranslation = 'Я не имею личных предпочтений, но я могу предоставить информацию о различных интересах и hobbies. Многие люди любят читать, бывать в природе, заниматься спортом или изучать новые языки.';
  const llama3b = ai.AI_MODELS.find(model => model.id === 'llama-3.2-3b');
  assert.ok(llama3b, 'use the same model selected in the reported incident');
  const openingCommand = { role: 'user', kind: 'command', action: 'translate', content: openingSource };
  assert.ok(reply.findTutorReplyProblems({ reply: wrongOpeningTranslation, messages: [openingCommand] }).length >= 2);
  const beforeOpening = nativeCalls.length;
  const openingTranslation = await ai.completeTutorMessage({ ...translationArgs, model: llama3b, messages: [openingCommand] });
  assert.equal(openingTranslation.text, 'Давай начнём с чего-нибудь простого. Что тебе нравится делать в свободное время?');
  assert.equal(nativeCalls.length, beforeOpening, 'built-in openings have a checked translation and bypass the model');
  outputs.push('Какая у вас сейчас погода?', 'I mean: is it sunny or rainy where you are?');
  const clarification = await ai.completeTutorMessage({
    ...translationArgs, model: llama3b, dialogueMode: 'conversation',
    messages: [{ role: 'assistant', content: source },
      { role: 'user', kind: 'command', action: 'translate', content: source },
      { role: 'assistant', action: 'translate', content: wrongOpeningTranslation },
      { role: 'user', content: 'what' }],
  });
  assert.equal(clarification.text, 'I mean: is it sunny or rainy where you are?');
  assert.match(nativeCalls.at(-1).messages[0].content, /What do you think about the weather/);
  assert.ok(!nativeCalls.at(-1).messages.some(item => item.content.includes('предпочтений')));

  const { isVoicePracticeTurn } = load(path.join(__dirname, '../src/utils/voiceCoachReply'));
  const scenario = { id: 'doctor', role: 'a doctor in a fictional appointment', context: 'Ask how the learner feels.', opening: 'Hello. What seems to be the problem today?' };
  const firstDoctorTurn = { model: llama3b, level: 'A2', scenario, mode: 'guided', strictness: 'gentle', responseLength: 'short',
    messages: [{ role: 'assistant', content: scenario.opening }, { role: 'user', content: 'Sorry' }] };
  assert.equal(isVoicePracticeTurn('Sorry'), false);
  assert.equal(isVoicePracticeTurn("Sorry, I've had a headache since yesterday."), true);
  const beforeApology = nativeCalls.length;
  assert.deepEqual(await ai.completeVoiceCoachMessage(firstDoctorTurn), { text: 'No problem. How are you feeling today?', comment: 'Всё в порядке. Расскажи, что тебя беспокоит.' });
  assert.equal(nativeCalls.length, beforeApology);
  const doctorArgs = { ...firstDoctorTurn, messages: [firstDoctorTurn.messages[0], { role: 'user', content: 'My head hurt.' }] };
  const wrongVoiceReply = 'Врач: О, у вас разные симптомы? А как они начались?';
  const doctorReply = 'When did your headache start?';
  const note = 'Если голова болит сейчас, скажи «My head hurts».';
  const spoken = [];
  outputs.push(wrongVoiceReply, doctorReply + '\nРУССКИЙ КОММЕНТАРИЙ: ' + note);
  assert.deepEqual(await ai.completeVoiceCoachMessage({ ...doctorArgs, onToken: text => spoken.push(text) }), { text: doctorReply, comment: note });
  assert.deepEqual(spoken, [doctorReply]);
  outputs.push(doctorReply + '\nРУССКИЙ КОММЕНТАРИЙ: ' + note);
  assert.deepEqual(await ai.completeVoiceCoachMessage({ ...doctorArgs, mode: 'english' }), { text: doctorReply });
  outputs.push(wrongVoiceReply, wrongVoiceReply);
  assert.deepEqual(await ai.completeVoiceCoachMessage({ ...doctorArgs, mode: 'english' }), { text: 'Could you say a little more, please?' });
  const stoppedVoice = new AbortController();
  stoppedVoice.abort();
  await assert.rejects(ai.completeVoiceCoachMessage({ ...firstDoctorTurn, signal: stoppedVoice.signal }), { name: 'AbortError' });
  const free = { ...doctorArgs, scenario: { id: 'free', role: 'a conversation partner', context: 'Open conversation' } };
  const early = [];
  const bridge = 'Конечно, давай про политику. Расскажи, что тебя в ней интересует.';
  outputs.push(`Sure, we can change the subject. What do you think about local politics?\nРУССКАЯ РЕПЛИКА: ${bridge}`);
  assert.deepEqual(await ai.completeVoiceCoachMessage({ ...free, onSentence: text => early.push(text) }), {
    text: 'Sure, we can change the subject. What do you think about local politics?',
    comment: bridge,
  });
  assert.deepEqual(early, ['Sure, we can change the subject.']);
  assert.match(nativeCalls.at(-1).messages[0].content, /let them change it/);
  outputs.push('We can talk about it. Продолжим разговор.');
  assert.equal((await ai.completeVoiceCoachMessage({ ...free, onSentence() {} })).text, 'We can talk about it.');
  const roughMessages = [{ role: 'user', content: 'Roast me for missing the bus twice.' }];
  const roughReply = 'Damn, you are a stubborn idiot. Did the bus win both rounds?';
  const roughVoice = [];
  outputs.push(roughReply);
  assert.equal((await ai.completeVoiceCoachMessage({ ...free, messages: roughMessages, onSentence: sentence => roughVoice.push(sentence) })).text, roughReply);
  assert.deepEqual(roughVoice, ['Damn, you are a stubborn idiot.']);
  assert.match(nativeCalls.at(-1).messages[0].content, /Swear or use blunt insults/);
  const roughChat = { model: llama3b, level: 'A2', topic: 'Свободный разговор', messages: roughMessages };
  outputs.push('Привет!', roughReply);
  assert.equal((await ai.completeTutorMessage(roughChat)).text, roughReply);
  for (const request of nativeCalls.slice(-2)) assert.match(request.messages[0].content, /Swear or use blunt insults/);
  const rudeTranslation = 'Чёрт, ты упрямый идиот.';
  outputs.push(rudeTranslation);
  assert.equal((await ai.completeTutorMessage({ ...roughChat, messages: [
    { role: 'user', kind: 'command', action: 'translate', content: roughVoice[0] },
  ] })).text, rudeTranslation);
  assert.match(nativeCalls.at(-1).messages[0].content, /Translate profanity and insults at the same strength/);
  const filmQuestion = 'What kind of movies do you like?';
  const longCall = [{ role: 'assistant', content: 'What should I call you?' }, { role: 'user', content: 'My name is Alex.' },
    { role: 'assistant', content: filmQuestion }, { role: 'user', content: 'Mostly comedies.' },
    { role: 'assistant', content: 'How do you get to work?' }, { role: 'user', content: 'I ride a bicycle.' },
    ...Array.from({ length: 6 }, (_, i) => [{ role: 'assistant', content: `Tell me about another part of your day. Example ${i + 1}.` },
      { role: 'user', content: `I read for ${i + 1} hours.` }]).flat(),
    { role: 'assistant', content: 'What else would you like to discuss?' }, { role: 'user', content: 'Can we go back to films?' }];
  const memoryReply = 'You mentioned comedies. What was the funniest one you watched recently?';
  const earlyMemory = [];
  const beforeMemory = nativeCalls.length;
  outputs.push(`${filmQuestion} Let's get back to films.`, memoryReply);
  assert.equal((await ai.completeVoiceCoachMessage({ ...free, messages: longCall, onSentence: text => earlyMemory.push(text) })).text, memoryReply);
  for (const request of nativeCalls.slice(beforeMemory)) {
    assert.match(request.messages[0].content, /Earlier learner answers .*What kind of movies do you like\?.*Mostly comedies\./);
    assert.match(request.messages[0].content, /learner already gave their name: Alex/);
    assert.ok(request.messages.length <= 9);
    assert.ok(!request.messages.slice(1).some(message => message.content === 'Mostly comedies.'));
  }
  assert.deepEqual(earlyMemory, ['You mentioned comedies.']);
  outputs.push(filmQuestion);
  const repeatedOnRequest = [...longCall, { role: 'assistant', content: filmQuestion }, { role: 'user', content: 'Could you repeat that?' }];
  assert.equal((await ai.completeVoiceCoachMessage({ ...free, messages: repeatedOnRequest })).text, filmQuestion);
  outputs.push('What do you like to do in your free time?');
  await ai.completeVoiceCoachMessage({ ...free, messages: [{ role: 'user', content: 'Let’s start a new chat.' }] });
  assert.doesNotMatch(nativeCalls.at(-1).messages[0].content, /Earlier learner answers|Alex|comedies/);
  const learnerQuestion = [{ role: 'user', content: 'Did you went to the station yesterday?' }];
  outputs.push('Yes, I went there in the morning.');
  const explained = await ai.completeVoiceCoachMessage({ ...free, messages: learnerQuestion });
  assert.match(explained.comment, /начальная форма/);
  assert.match(explained.example, /^Did you buy/);
  const example = 'Could I have a cup of tea, please?';
  const explanation = 'Это вежливая просьба, которую можно использовать в кафе. Попробуй повторить.';
  const modelLesson = `Would you like to try it?\nРУССКАЯ РЕПЛИКА: ${explanation}\nАНГЛИЙСКИЙ ПРИМЕР: ${example}`;
  const spokenHelp = [];
  outputs.push('What would you like?', modelLesson);
  assert.deepEqual(await ai.completeVoiceCoachMessage({ ...free, messages: [{ role: 'user', content: 'How do I say that in English?' }],
    onSentence: sentence => spokenHelp.push(sentence) }), { text: 'Would you like to try it?', comment: explanation, example });
  assert.deepEqual(spokenHelp, []);
  assert.match(nativeCalls.at(-1).messages[0].content, /The learner needs Russian support/);
  outputs.push('Do you go to the cinema on weekends?');
  assert.match((await ai.completeVoiceCoachMessage({ ...free, messages: [{ role: 'user', content: 'I love comedies.' }] })).comment, /по-английски|на английском/);
  const russianSupport = 'Я спрашиваю, когда ты обычно ходишь в кино.';
  outputs.push(`When do you usually go to the cinema?\nРУССКАЯ РЕПЛИКА: ${russianSupport}`);
  assert.equal((await ai.completeVoiceCoachMessage({ ...free, messages: [
    { role: 'assistant', content: 'Do you go to the cinema on weekends?', comment: bridge }, { role: 'user', content: 'What?' },
  ] })).comment, russianSupport);
  assert.ok(nativeCalls.at(-1).messages.some(message => message.content.includes(bridge)), 'recent Russian turns are part of guided conversation history');
  outputs.push(modelLesson);
  assert.deepEqual(await ai.completeVoiceCoachMessage({ ...free, mode: 'english', messages: learnerQuestion }), { text: 'Would you like to try it?' });
  const { interviewContext, interviewProgress } = load(path.join(__dirname, '../src/utils/interview'));
  const interviewMessages = [{ role: 'user', id: 'candidate-1', content: 'I have experience in customer service.', interviewStepId: 'intro' }];
  const scenarioContext = interviewContext(interviewProgress([]), interviewProgress(interviewMessages));
  for (const model of ai.AI_MODELS.slice(0, 3)) {
    outputs.push('Спасибо за ответ.', 'Customer service experience is relevant to this role.');
    await ai.completeTutorMessage({ model, level: 'A2', topic: 'Работа', dialogueMode: 'interview', messages: interviewMessages, scenarioContext });
    for (const call of nativeCalls.slice(-2)) {
      assert.match(call.messages[0].content, /React to a concrete detail/, 'interview guidance survives context budgeting and repair');
    }
  }
  const partialReport = await comparison.runTutorComparison({
    models: targets, loadModel: async model => { if (model === targets[0]) throw new Error('Missing test model'); },
    completeTutorMessage: async () => ({ text: 'A reply from the remaining model.' }),
  });
  assert.equal(partialReport[0].error, 'Missing test model');
  assert.equal(partialReport[1].cases.length, 3);
  assert.equal(outputs.length, 0);
  console.log('Tutor passed: actual service prompts/context, English A1–C1, context for short replies, same prompts for Gemma and Llama, explicit translation, repaired/rejected answers, cancellation, buffered output and keyboard coordinate cases. Native model quality and keyboard movement still need an iPhone.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
