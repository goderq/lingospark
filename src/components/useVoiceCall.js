import { useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import { ExpoSpeechRecognitionModule as recognizer, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { completeVoiceCoachMessage } from '../services/localAi';
import { cancelSpeechRecording, startSpeechRecording, stopSpeechRecording, transcribeSpeechData } from '../services/offlineSpeech';
import { now, recordTiming } from '../utils/performance';
import { speak, stopSpeech } from '../utils/speech';
import { createVoiceEndpoint, isVoiceInterruption } from '../utils/voiceCall';
import { asksForVoiceExplanation } from '../utils/voiceCoachReply';

const listenOptions = {
  lang: 'en-US', interimResults: true, maxAlternatives: 1, requiresOnDeviceRecognition: true, addsPunctuation: true,
  iosTaskHint: 'dictation', iosCategory: { category: 'playAndRecord', categoryOptions: ['defaultToSpeaker', 'allowBluetooth'], mode: 'voiceChat' },
  iosVoiceProcessingEnabled: true,
};
const interruptCommand = /^(?:stop|wait|hold on|let me speak)[.!?,\s]*$/i;
const dialoguePart = text => ({ text, language: 'en-US', kind: 'dialogue' });

export default function useVoiceCall() {
  const [status, setStatus] = useState('ready');
  const [error, setError] = useState('');
  const [messages, setMessages] = useState([]);
  const [liveReply, setLiveReply] = useState('');
  const [engine, setEngine] = useState(null);
  const callRef = useRef(null);
  const recognitionRef = useRef(null);
  const sequence = useRef(0);

  const isCurrent = call => callRef.current === call && !call.paused;
  const changeStatus = (call, next) => { call.status = next; setStatus(next); };
  const addMessage = (call, role, content, teaching = {}) => {
    call.messages = [...call.messages, { id: `call-${++sequence.current}`, role, content, ...teaching }];
    setMessages(call.messages);
  };
  const saveReply = (call, turn) => {
    if (!turn.replay && (turn.heard || turn.taught?.comment)) addMessage(call, 'assistant', turn.heard, turn.taught);
  };
  const clearNext = call => { clearTimeout(call.nextTimer); call.waiting = false; };

  function closeRecognition() {
    const session = recognitionRef.current;
    if (!session || session.intent === 'closing') return;
    clearTimeout(session.timer);
    session.intent = 'closing';
    try { recognizer.abort(); } catch { recognitionRef.current = null; }
  }

  function startRecognition(call, intent) {
    if (recognitionRef.current || !isCurrent(call)) return false;
    const session = { call, intent, text: '', at: now() };
    recognitionRef.current = session;
    try {
      recognizer.start({ ...listenOptions, continuous: intent === 'monitor' });
      return true;
    } catch {
      recognitionRef.current = null;
      return false;
    }
  }

  function offerMicrophone(call) {
    if (!isCurrent(call) || !call.settings.autoContinue) return;
    clearNext(call);
    call.nextTimer = setTimeout(() => listen(call), 180);
  }

  function failTurn(call, message) {
    if (!isCurrent(call)) return;
    setError(message);
    changeStatus(call, 'ready');
  }

  function listen(call = callRef.current) {
    if (!call || !isCurrent(call) || !['ready', 'paused'].includes(call.status)) return;
    clearNext(call);
    setError('');
    if (recognitionRef.current) {
      call.waiting = true;
      closeRecognition();
      return;
    }
    if (call.engine === 'system') {
      if (startRecognition(call, 'listen')) changeStatus(call, 'listening');
      else failTurn(call, 'Не удалось запустить распознавание на iPhone.');
      return;
    }
    const detect = createVoiceEndpoint();
    try {
      startSpeechRecording((level, duration) => {
        if (!isCurrent(call) || !call.recording || !call.settings.autoContinue) return;
        const endpoint = detect(level, duration);
        if (endpoint?.type === 'turn') stopListening(now() - endpoint.trailingMs);
        if (endpoint?.type === 'idle') {
          call.recording = false;
          cancelSpeechRecording().finally(() => failTurn(call, 'Голос не услышан. Нажми на микрофон, чтобы продолжить.'));
        }
      });
      call.recording = true;
      changeStatus(call, 'listening');
    } catch (cause) { failTurn(call, cause.message || 'Не удалось начать запись.'); }
  }

  async function stopListening(at = now()) {
    const call = callRef.current;
    if (!call || !isCurrent(call) || call.status !== 'listening') return;
    if (call.engine === 'system') {
      const session = recognitionRef.current;
      if (!session || session.call !== call || session.stopping) return;
      clearTimeout(session.timer);
      session.stopping = true;
      recognizer.stop();
      return;
    }
    if (!call.recording) return;
    call.recording = false;
    changeStatus(call, 'transcribing');
    const request = new AbortController();
    call.transcription = request;
    try {
      const recording = await stopSpeechRecording({ saveAudio: false });
      if (!isCurrent(call) || request.signal.aborted) return;
      const started = now();
      const result = await transcribeSpeechData(call.speechModel, recording.pcm16, undefined, request.signal);
      if (!isCurrent(call) || request.signal.aborted) return;
      recordTiming('voice_transcribe', now() - started);
      const text = result.result?.trim();
      if (text) processSpeech(call, text, at);
      else failTurn(call, 'Речь не распознана. Нажми на микрофон и попробуй ещё раз.');
    } catch (cause) {
      if (!request.signal.aborted) failTurn(call, cause.message || 'Не удалось распознать речь.');
    } finally { if (call.transcription === request) call.transcription = null; }
  }

  function monitor(call, turn) {
    if (call.engine !== 'system' || !call.settings.autoContinue || turn.part?.kind !== 'dialogue' || turn.monitoredPart === turn.part) return;
    if (startRecognition(call, 'monitor')) turn.monitoredPart = turn.part;
  }

  function playNext(call, turn) {
    if (!isCurrent(call) || call.turn !== turn || turn.part) return;
    if (!turn.queue.length) {
      if (!turn.done) return;
      call.turn = null;
      saveReply(call, turn);
      setLiveReply('');
      closeRecognition();
      changeStatus(call, 'ready');
      if (!turn.failed) offerMicrophone(call);
      return;
    }
    const part = turn.queue.shift();
    turn.part = part;
    changeStatus(call, part.kind === 'dialogue' ? 'speaking' : 'explaining');
    if (part.kind === 'dialogue') monitor(call, turn);
    else closeRecognition();
    const finish = () => {
      if (!isCurrent(call) || call.turn !== turn || turn.part !== part) return;
      turn.part = null;
      playNext(call, turn);
    };
    const failPlayback = () => {
      if (!isCurrent(call) || call.turn !== turn || turn.part !== part) return;
      turn.failed = true;
      setError(part.language === 'ru-RU' ? 'Не удалось озвучить пояснение. Проверь русский голос iPhone.' : 'Не удалось озвучить ответ. Проверь английский голос iPhone.');
      finish();
    };
    speak(part.text, { language: part.language, rate: call.settings.speechRate, useApplicationAudioSession: true,
      onStart: () => {
        if (!isCurrent(call) || call.turn !== turn || turn.part !== part) return;
        if (!turn.audioStarted && turn.at != null) recordTiming('voice_turn_to_audio', Math.max(0, now() - turn.at));
        turn.audioStarted = true;
        if (part.kind === 'dialogue') turn.heard = [turn.heard, part.text].filter(Boolean).join(' ');
        else turn.taught = { ...turn.taught, [part.kind]: part.text };
        if (!turn.replay) setLiveReply(part.kind === 'dialogue' ? turn.heard : part.text);
        monitor(call, turn);
      }, onDone: finish, onStopped: finish, onError: failPlayback,
    }).then(played => { if (!played) failPlayback(); });
  }

  async function processSpeech(call, text, at, explanationTarget) {
    if (!isCurrent(call) || call.turn) return;
    const turn = { controller: new AbortController(), queue: [], heard: '', at };
    call.turn = turn;
    if (text) addMessage(call, 'user', text);
    changeStatus(call, 'thinking');
    let first = '';
    try {
      if (call.recording) {
        call.recording = false;
        await cancelSpeechRecording();
        if (!isCurrent(call) || call.turn !== turn) return;
      }
      const result = await completeVoiceCoachMessage({ ...call.settings, messages: call.messages, signal: turn.controller.signal,
        explanationTarget,
        onSentence: sentence => {
          if (!isCurrent(call) || call.turn !== turn) return;
          first = sentence;
          turn.queue.push(dialoguePart(first));
          playNext(call, turn);
        },
      });
      if (!isCurrent(call) || call.turn !== turn) return;
      const remainder = first && result.text.startsWith(first) ? result.text.slice(first.length).trim() : first ? '' : result.text;
      const teaching = Boolean(explanationTarget) || asksForVoiceExplanation(text);
      const explanation = [];
      if (result.comment) explanation.push({ text: result.comment, language: 'ru-RU', kind: 'comment' });
      if (result.example) explanation.push({ text: result.example, language: 'en-US', kind: 'example' });
      if (teaching) turn.queue.push(...explanation);
      if (remainder) turn.queue.push(dialoguePart(remainder));
      if (!teaching) turn.queue.push(...explanation);
    } catch (cause) {
      if (!isCurrent(call) || call.turn !== turn) return;
      turn.failed = true;
      setError(cause.message || 'Не удалось получить голосовой ответ.');
    } finally {
      if (isCurrent(call) && call.turn === turn) { turn.done = true; playNext(call, turn); }
    }
  }

  function interrupt(call, preserveRecognition = false) {
    const turn = call.turn;
    if (!turn) return;
    call.turn = null;
    turn.controller?.abort();
    saveReply(call, turn);
    setLiveReply('');
    if (!preserveRecognition) closeRecognition();
    changeStatus(call, preserveRecognition ? 'listening' : 'ready');
    stopSpeech().then(() => { if (!preserveRecognition && isCurrent(call)) listen(call); });
  }

  function finishRecognition(session, text) {
    const { call, at, intent } = session;
    if (!text || ['closing', 'monitor', 'submitted'].includes(intent)) return;
    clearTimeout(session.timer);
    session.intent = 'submitted';
    if (intent === 'interrupt' && interruptCommand.test(text)) { changeStatus(call, 'ready'); offerMicrophone(call); }
    else processSpeech(call, text, at);
  }

  useSpeechRecognitionEvent('result', event => {
    const session = recognitionRef.current;
    if (!session || !isCurrent(session.call) || ['closing', 'submitted'].includes(session.intent)) return;
    const text = event.results?.[0]?.transcript?.trim();
    if (!text) return;
    const { call } = session;
    if (session.intent === 'monitor') {
      if (!call.turn || !isVoiceInterruption(text, call.turn.heard)) return;
      session.intent = 'interrupt';
      interrupt(call, true);
    }
    if (session.text !== text) {
      if (!event.isFinal || !session.text) session.at = now();
      session.text = text;
      if (!event.isFinal && call.settings.autoContinue && !session.stopping) {
        clearTimeout(session.timer);
        session.timer = setTimeout(() => { if (recognitionRef.current === session) stopListening(); }, 1150);
      }
    }
    if (event.isFinal) {
      const flush = session.intent === 'interrupt' && !session.stopping;
      finishRecognition(session, text);
      if (flush) recognizer.stop();
    }
  });

  useSpeechRecognitionEvent('end', () => {
    const session = recognitionRef.current;
    if (!session) return;
    clearTimeout(session.timer);
    recognitionRef.current = null;
    const call = callRef.current;
    if (!call || !isCurrent(call)) return;
    if (call.waiting) { listen(call); return; }
    if (session.call !== call) return;
    if (['listen', 'interrupt'].includes(session.intent) && call.status === 'listening') {
      if (session.text) finishRecognition(session, session.text);
      else changeStatus(call, 'ready');
    }
    if (call.turn?.part) monitor(call, call.turn);
  });

  useSpeechRecognitionEvent('error', event => {
    const session = recognitionRef.current;
    if (!session || !isCurrent(session.call) || !['listen', 'interrupt'].includes(session.intent)) return;
    const { call } = session;
    if (event.error === 'aborted' || session.text) return;
    if (call.speechModel && ['language-not-supported', 'service-not-allowed', 'network', 'client'].includes(event.error)) {
      call.engine = 'whisper';
      setEngine('whisper');
      changeStatus(call, 'ready');
      offerMicrophone(call);
    } else failTurn(call, event.error === 'no-speech' ? 'Голос не услышан. Нажми на микрофон, чтобы продолжить.'
      : 'Локальное распознавание English (US) недоступно. Проверь настройки iPhone или выбери Whisper.');
  });

  function pause(call) {
    call.paused = true;
    clearNext(call);
    closeRecognition();
    if (call.recording) { call.recording = false; cancelSpeechRecording().catch(() => {}); }
    call.transcription?.abort();
    call.turn?.controller?.abort();
    if (call.turn) saveReply(call, call.turn);
    call.turn = null;
    setLiveReply('');
    changeStatus(call, 'paused');
    return stopSpeech();
  }

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      const call = callRef.current;
      if (state !== 'active' && call?.started && !call.paused) pause(call);
    });
    return () => {
      subscription.remove();
      const call = callRef.current;
      callRef.current = null;
      if (!call) return;
      clearNext(call);
      closeRecognition();
      if (call.recording) cancelSpeechRecording().catch(() => {});
      call.transcription?.abort();
      call.turn?.controller?.abort();
      stopSpeech();
    };
  }, []);

  async function start(settings, speechModel, preferWhisper) {
    if (callRef.current) return false;
    const call = { settings, speechModel, messages: [] };
    callRef.current = call;
    changeStatus(call, 'starting');
    setError('');
    try {
      let chosen = 'whisper';
      if ((!preferWhisper || !speechModel) && (Platform.OS === 'ios' || recognizer.supportsOnDeviceRecognition())) {
        const permission = await recognizer.requestPermissionsAsync();
        if (permission.granted) chosen = 'system';
      }
      if (chosen === 'whisper') {
        if (!speechModel) throw Error('Разреши локальное распознавание в настройках iPhone или скачай модель Whisper в разделе «ИИ».');
        if (!(await requestRecordingPermissionsAsync()).granted) throw Error('Разреши микрофон в настройках iPhone.');
      }
      if (!isCurrent(call)) return false;
      await stopSpeech();
      if (!isCurrent(call)) return false;
      call.engine = chosen;
      call.started = true;
      setMessages([]);
      setEngine(chosen);
      const opening = { queue: [dialoguePart(settings.scenario.opening)], heard: '', done: true };
      call.turn = opening;
      playNext(call, opening);
      return true;
    } catch (cause) {
      if (callRef.current === call) { callRef.current = null; setStatus('ready'); setError(cause.message); }
      return false;
    }
  }

  async function end() {
    const call = callRef.current;
    if (!call) return [];
    callRef.current = null;
    await pause(call);
    return call.messages;
  }

  const microphone = () => {
    const call = callRef.current;
    if (!call) return;
    if (call.turn) interrupt(call);
    else if (call.status === 'listening') stopListening();
    else { call.paused = false; listen(call); }
  };

  async function replay(text) {
    const call = callRef.current;
    if (!call || !isCurrent(call) || call.turn || call.transcription) return;
    clearNext(call);
    closeRecognition();
    const turn = { queue: [dialoguePart(text)], heard: '', done: true, replay: true };
    call.turn = turn;
    changeStatus(call, 'speaking');
    if (call.recording) { call.recording = false; await cancelSpeechRecording().catch(() => {}); }
    playNext(call, turn);
  }

  function explain(text) {
    const call = callRef.current;
    if (!text?.trim() || !call || !isCurrent(call) || call.turn || call.transcription || call.settings.mode === 'english') return;
    clearNext(call);
    closeRecognition();
    processSpeech(call, '', now(), text);
  }

  return { start, end, microphone, replay, explain, status, error, messages, liveReply, engine };
}
