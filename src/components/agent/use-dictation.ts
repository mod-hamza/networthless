"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type RecognitionResult = { 0: { transcript: string }; isFinal: boolean };
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
type RecognitionCtor = new () => Recognition;

function speechCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Voice dictation. Uses the browser Web Speech API when present, else records with MediaRecorder
 * and uploads to /api/agent/transcribe (the STT provider). Needs HTTPS (or localhost).
 */
export function useDictation({ onText, onError }: { onText: (text: string) => void; onError: (message: string) => void }) {
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [supported, setSupported] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const media = useRef<MediaRecorder | null>(null);
  const onTextRef = useRef(onText);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onTextRef.current = onText;
    onErrorRef.current = onError;
  });

  useEffect(() => {
    setSupported(Boolean(speechCtor()) || (typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia)));
    return () => {
      rec.current?.stop();
      if (media.current && media.current.state !== "inactive") media.current.stop();
    };
  }, []);

  const stop = useCallback(() => {
    rec.current?.stop();
    if (media.current && media.current.state !== "inactive") media.current.stop();
  }, []);

  const start = useCallback(async () => {
    const Ctor = speechCtor();
    if (Ctor) {
      const r = new Ctor();
      r.lang = navigator.language || "en-US";
      r.interimResults = false;
      r.continuous = false;
      r.onresult = (e) => {
        const text = Array.from(e.results)
          .map((x) => x[0].transcript)
          .join(" ")
          .trim();
        if (text) onTextRef.current(text);
      };
      r.onerror = (e) => {
        onErrorRef.current(e.error === "not-allowed" ? "Microphone access was blocked." : "Could not hear that. Try again.");
        setListening(false);
      };
      r.onend = () => setListening(false);
      rec.current = r;
      setListening(true);
      r.start();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      const mr = new MediaRecorder(stream);
      media.current = mr;
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setListening(false);
        if (chunks.length === 0) return;
        setBusy(true);
        try {
          const blob = new Blob(chunks, { type: mr.mimeType || "audio/webm" });
          const form = new FormData();
          form.set("audio", blob, "voice.webm");
          const res = await fetch("/api/agent/transcribe", { method: "POST", body: form });
          const json = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
          if (!res.ok || !json.text) onErrorRef.current(json.error ?? "Transcription failed.");
          else onTextRef.current(json.text);
        } catch {
          onErrorRef.current("Transcription failed.");
        } finally {
          setBusy(false);
        }
      };
      setListening(true);
      mr.start();
    } catch {
      setListening(false);
      onErrorRef.current("Microphone access was blocked.");
    }
  }, []);

  const toggle = useCallback(() => {
    if (listening) stop();
    else void start();
  }, [listening, start, stop]);

  return { supported, listening, busy, toggle };
}
