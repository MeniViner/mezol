import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui';

type RecognitionResult = { isFinal: boolean; 0?: { transcript: string } };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  onnomatch: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

export function VoiceInput({ onTranscript, onError }: {
  onTranscript: (text: string) => void;
  onError: (message: string) => void;
}) {
  const speech = window as Window & {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  const SpeechRecognition = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
  const active = useRef<Recognition | null>(null);
  const callbacks = useRef({ onTranscript, onError });
  callbacks.current = { onTranscript, onError };
  const [listening, setListening] = useState(false);

  useEffect(() => () => {
    const recognition = active.current;
    active.current = null;
    recognition?.abort();
  }, []);

  if (!SpeechRecognition) return null;

  function toggle() {
    if (active.current) {
      active.current.stop();
      return;
    }
    if (!SpeechRecognition) return;
    const recognition = new SpeechRecognition();
    active.current = recognition;
    recognition.lang = 'he-IL';
    recognition.continuous = false;
    recognition.interimResults = false;

    function finish() {
      if (active.current !== recognition) return false;
      active.current = null;
      setListening(false);
      return true;
    }

    function fail(message: string) {
      if (finish()) callbacks.current.onError(message + ' אפשר להמשיך להקליד.');
    }

    recognition.onend = finish;
    recognition.onerror = event => {
      if (event.error === 'aborted') { finish(); return; }
      fail(event.error === 'not-allowed' || event.error === 'service-not-allowed'
        ? 'המיקרופון לא קיבל הרשאה.'
        : 'ההכתבה לא זמינה כרגע.');
    };
    recognition.onnomatch = () => fail('לא זוהה טקסט.');
    recognition.onresult = event => {
      if (active.current !== recognition) return;
      const transcript = Array.from(event.results)
        .slice(event.resultIndex)
        .flatMap(result => result.isFinal && result[0] ? [result[0].transcript.trim()] : [])
        .filter(Boolean)
        .join(' ');
      if (transcript) callbacks.current.onTranscript(transcript);
    };
    try {
      recognition.start();
      setListening(true);
    } catch {
      fail('ההכתבה לא זמינה כרגע.');
    }
  }

  return <Button tone="quiet" onClick={toggle} aria-pressed={listening}
    title="ההכתבה משתמשת בזיהוי הדיבור של הדפדפן. ספק הדפדפן עשוי לעבד את השמע.">
    {listening ? 'סיום הכתבה' : 'הכתבה'}
  </Button>;
}
