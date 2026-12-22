"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "../lib/api";
import ru from "../messages/voice-ru.json";
import en from "../messages/voice-en.json";

type SpeechResult = { isFinal: boolean; 0: { transcript: string } };
type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: { results: ArrayLike<SpeechResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start(): void; stop(): void; abort(): void;
};
type SpeechWindow = Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
type State = "idle" | "starting" | "listening" | "paused" | "stopping";
type Completion = "done" | "limitDone";
const SESSION_LIMIT_MS = 5 * 60 * 1000;

export function VoiceLanguage({locale,language,disabled,onChange}: {
  locale: Locale; language: string; disabled: boolean; onChange: (value:string)=>void;
}) {
  const t = locale === "ru-RU" ? ru : en;
  return <label className="voice-language"><span>{t.language}</span><select aria-label={t.language} value={language} disabled={disabled} onChange={e => onChange(e.target.value)}><option value="ru-RU">Русский</option><option value="en-US">English</option><option value="ja-JP">日本語</option><option value="zh-CN">中文</option><option value="es-ES">Español</option><option value="fr-FR">Français</option><option value="de-DE">Deutsch</option><option value="ar-SA">العربية</option></select></label>;
}

export function VoiceInput({ locale, uiLocale, speechLanguage, text, disabled, onText, onBusy, onDraft }: {
  speechLanguage?: string;
  locale: Locale; uiLocale?: Locale; text: string; disabled: boolean;
  onText: (text: string, recognitionLocale: string) => void; onBusy: (busy: boolean) => void;
  onDraft?: (text:string|null)=>void;
}) {
  const t = (uiLocale ?? locale) === "ru-RU" ? ru : en;
  const [supported, setSupported] = useState<boolean | null>(null);
  const [localLanguage, setLanguage] = useState<string>(uiLocale ?? locale);
  const language = speechLanguage ?? localLanguage;
  const [state, setState] = useState<State>("idle");
  const [preview, setPreview] = useState("");
  const [status, setStatus] = useState<Completion | "cancelled" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState("");
  const [recoveryLanguage, setRecoveryLanguage] = useState("ru-RU");
  const [diagnostic, setDiagnostic] = useState("");
  const recognition = useRef<Recognition | null>(null);
  const requestStop = useRef<(() => void) | null>(null);
  const requestResume = useRef<(() => void) | null>(null);
  const session = useRef<object | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const active = state !== "idle";
  const recording = state === "starting" || state === "listening";
  const [screenWarning,setScreenWarning] = useState(false);

  useEffect(() => {
    if (!recording) return;
    let closed = false;
    let lock: WakeLockSentinel | undefined;
    setScreenWarning(false);
    function lost() {
      if (!closed) setScreenWarning(true);
    }
    function hidden() {
      // Flush the last phrase while the recognizer is still reachable.
      if (document.hidden) requestStop.current?.();
    }
    async function acquire() {
      try {
        const acquired = await navigator.wakeLock.request("screen");
        if (closed) { await acquired.release(); return; }
        lock = acquired;
        lock.addEventListener("release",lost);
        if (lock.released) lost();
      } catch { lost(); }
    }
    document.addEventListener("visibilitychange",hidden);
    if (document.hidden) hidden();
    else void acquire();
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange",hidden);
      lock?.removeEventListener("release",lost);
      void lock?.release().catch(()=>{});
    };
  },[recording]);

  function clearTimers() { for (const id of timers.current) clearTimeout(id); timers.current.clear(); }
  function clearTimer(id: ReturnType<typeof setTimeout> | null) { if (id) { clearTimeout(id); timers.current.delete(id); } }
  function later(callback: () => void, delay: number) {
    const id=setTimeout(()=>{timers.current.delete(id);callback();},delay);
    timers.current.add(id);return id;
  }
  function detach(rec: Recognition) { rec.onstart = null; rec.onaudiostart = null; rec.onspeechstart = null; rec.onspeechend = null; rec.onend = null; rec.onresult = null; rec.onerror = null; }
  function abort(rec: Recognition) { try { rec.abort(); } catch {} }

  useEffect(() => {
    const win = window as SpeechWindow;
    setSupported(Boolean(window.isSecureContext && (win.SpeechRecognition || win.webkitSpeechRecognition)));
    return () => {
      clearTimers();
      if (recognition.current) { detach(recognition.current); abort(recognition.current); }
      recognition.current = null; requestStop.current = null; requestResume.current = null; session.current = null;
    };
  }, []);

  function cancel() {
    onDraft?.(null);
    clearTimers();
    session.current = null;
    const rec = recognition.current;
    if (rec) { detach(rec); abort(rec); }
    requestStop.current = null; requestResume.current = null;
    recognition.current = null; setState("idle"); onBusy(false);
    setPreview(""); setRecovery(""); setError(null); setStatus("cancelled"); setDiagnostic("");
  }

  function start() {
    const win = window as SpeechWindow;
    const Constructor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Constructor || session.current || disabled || recovery) return;
    setError(null); setStatus(null); setPreview(""); setDiagnostic("");
    const Recognizer=Constructor;
    const token={};session.current=token;
    const base=text;
    const beganAt=Date.now();
    let completedText="",roundFinal="",roundHeard="";
    let started=false,audioStarted=false,roundAudioStarted=false;
    let stopRequested=false,completion:Completion="done",rounds=0;
    let startupTimer:ReturnType<typeof setTimeout>|null=null;
    const current=()=>session.current===token;
    const join=(...parts:string[])=>parts.map(part=>part.trim()).filter(Boolean).join(" ");
    const finalText=()=>join(completedText,roundFinal);
    const heardText=()=>join(completedText,roundHeard);
    function exceptionCode(err: unknown) {
      return err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError") ? "not-allowed" : "unknown";
    }
    function finish(code?:string) {
      if(!current())return;
      const heard=heardText(),final=finalText();
      const rec=recognition.current;
      clearTimers();session.current=null;recognition.current=null;requestStop.current=null;requestResume.current=null;
      if(rec){detach(rec);abort(rec);}
      setState("idle");onBusy(false);setPreview("");
      onDraft?.(null);
      const merged=[base.trim(),final].filter(Boolean).join("\n");
      // A manual stop may arrive before the provider finalizes its last phrase.
      // Preserve every heard word for explicit review instead of dropping that tail.
      if(!code&&heard!==final)code=final?"unfinished-speech":"no-speech";
      if(!code&&!final)code=stopRequested?"no-speech":"ended-early";
      if(!code&&merged.length>10000)code="too-long";
      if(code){
        const knownCode=Object.hasOwn(t.errors,code)?code:"unknown";
        const draft=[base.trim(),heard].filter(Boolean).join("\n");
        if(onDraft && heard && draft.length<=10000){
          onText(draft,language);
          setError(knownCode==="no-speech"?"unfinished-speech":knownCode);
          return;
        }
        setError(knownCode);setRecovery(heard);setRecoveryLanguage(language);
        setDiagnostic(`${knownCode}; start=${started}; audio=${audioStarted}; stop=${stopRequested}; rounds=${rounds}; ${Date.now()-beganAt}ms`);
        return;
      }
      onText(merged,language);setStatus(completion);
    }
    function requestEnd(reason:Completion="done") {
      if(!current()||stopRequested)return;
      stopRequested=true;completion=reason;
      clearTimer(startupTimer);
      const rec=recognition.current;
      // A browser-ended round has no active audio to flush; earlier phrases remain final.
      if(!rec||!roundAudioStarted){finish();return;}
      setState("stopping");
      later(()=>finish("timeout"),10000);
      try{rec.stop();}catch(err){finish(exceptionCode(err));}
    }
    function beginRound() {
      if(!current()||stopRequested||recognition.current)return;
      requestResume.current=null;
      setState("starting");
      let rec:Recognition;
      try{rec=new Recognizer();}catch(err){finish(exceptionCode(err));return;}
      recognition.current=rec;roundAudioStarted=false;roundFinal="";roundHeard="";rounds++;
      const isRound=()=>current()&&recognition.current===rec;
      function ended() {
        if(!isRound())return;
        clearTimer(startupTimer);
        if(stopRequested){finish();return;}
        if(!roundAudioStarted){finish("ended-early");return;}
        // Preserve the last visible words through browser-imposed pauses.
        if(!onDraft&&roundHeard.trim()!==roundFinal.trim()){finish("unfinished-speech");return;}
        completedText=onDraft?heardText():finalText();roundFinal="";roundHeard="";
        detach(rec);recognition.current=null;
        // Mobile recognition services can end even with continuous=true.
        // Never reopen the microphone on a timer: each restart sounds on some
        // phones. Only an explicit Resume click may start the next round.
        requestResume.current=beginRound;
        setState("paused");
      }
      rec.onstart=()=>{if(isRound())started=true;};
      rec.onaudiostart=()=>{
        if(!isRound()||stopRequested)return;
        audioStarted=true;roundAudioStarted=true;clearTimer(startupTimer);
        setState("listening");
      };
      rec.onresult=event=>{
        if(!isRound())return;
        const results:SpeechResult[]=[];
        for(const result of Array.from(event.results)){
          const value=result[0].transcript.trim();
          if(!value)continue;
          // A mobile recognizer may emit the same partial phrase several
          // times before extending it. Keep equal, standalone final phrases.
          while(onDraft && results.length &&
            value.startsWith(results[results.length-1][0].transcript.trim()+" ")){
            results.pop();
          }
          results.push(result);
        }
        if (!results.some(result=>result[0].transcript.trim())) return;
        roundFinal=results.filter(result=>result.isFinal).map(result=>result[0].transcript).join(" ");
        roundHeard=results.map(result=>result[0].transcript).join(" ").trim();
        if(onDraft)onDraft([base.trim(),heardText()].filter(Boolean).join("\n"));
        else setPreview(heardText());
        if([base.trim(),heardText()].filter(Boolean).join("\n").length>10000)finish("too-long");
      };
      rec.onerror=event=>{
        if(!isRound())return;
        // No-speech pauses the session without an automatic microphone restart.
        // Permission, network and other failures preserve text for explicit recovery.
        if(event.error==="no-speech"&&stopRequested&&finalText()){
          // finish() still diverts to recovery if this round has an unfinished tail.
          finish();return;
        }
        if(event.error==="no-speech"&&roundAudioStarted&&!stopRequested){ended();abort(rec);return;}
        finish(event.error);
      };
      rec.onend=ended;
      startupTimer=later(()=>{if(isRound())finish("timeout");},20000);
      try{rec.lang=language;rec.continuous=true;rec.interimResults=Boolean(onDraft);rec.start();}
      catch(err){finish(exceptionCode(err));}
    }
    requestStop.current=()=>requestEnd();
    onBusy(true);
    later(()=>requestEnd("limitDone"),SESSION_LIMIT_MS);
    beginRound();
  }

  function stop() {
    requestStop.current?.();
  }

  const recoveredText = [text.trim(), recovery.trim()].filter(Boolean).join("\n");
  function recover() {
    if (disabled || !recovery.trim() || recoveredText.length > 10000) return;
    onText(recoveredText, recoveryLanguage);
    setRecovery(""); setError(null); setDiagnostic(""); setStatus("done");
  }

  return <div className="voice-input" data-voice-state={state}>
    <div className="voice-controls">
      {speechLanguage===undefined && <VoiceLanguage locale={uiLocale ?? locale} language={language} disabled={active || disabled} onChange={setLanguage}/>}
      {!active ? (
        <button type="button" className="mic-button mic-start" disabled={disabled || !supported || Boolean(recovery)} onClick={start} aria-describedby="voice-notice">
          <svg className="mic-track" width="0" height="0" fill="none" strokeLinecap="round" aria-hidden="true" focusable="false">
            <rect width="100%" height="100%" rx="17" pathLength="100" stroke="#dac0ff" strokeOpacity=".4" strokeWidth="2"/>
            <rect width="100%" height="100%" rx="17" pathLength="100" stroke="#e6acff" strokeWidth="3" strokeDasharray="22 28"/>
            <rect width="100%" height="100%" rx="17" pathLength="100" stroke="#ffe0ff" strokeWidth="3" strokeDasharray="12 38"/>
            <rect width="100%" height="100%" rx="17" pathLength="100" stroke="white" strokeWidth="3.5" strokeDasharray="4 46"/>
          </svg>
          <span className="mic-orb" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <rect x="9" y="2" width="6" height="12" rx="3"/>
              <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/>
            </svg>
          </span>
          <span>{t.start}</span>
        </button>
      ) : <>
        <button type="button" className="text-button" onClick={cancel}>{t.cancel}</button>
        <button type="button" className={state === "paused" ? "mic-button" : "mic-button recording"} onClick={stop} disabled={state === "starting" || state === "stopping"}>
          {state === "listening" && <span className="mic-wave" aria-hidden="true"><i/><i/><i/><i/><i/></span>}
          <span>{t.stop}</span>
        </button>
        {state === "paused" && <button type="button" className="mic-button" onClick={() => requestResume.current?.()}>{t.resume}</button>}
      </>}
    </div>
    <p id="voice-notice" className="field-help">{supported === false ? t.unsupported : t.notice}</p>
    {recording && screenWarning && <p role="status" className="field-help">
      {(uiLocale ?? locale)==="ru-RU" ? "Экран может погаснуть. Во время диктовки иногда касайтесь свободного места на экране." : "Your screen may sleep. Tap an empty area occasionally while dictating."}
    </p>}
    <div role="status" aria-live="polite" className="voice-status">{active ? t[state as Exclude<State,"idle">] : status ? t[status] : ""}</div>
    {preview && <p className="voice-preview" aria-label={t.preview}>{preview}</p>}
    {error && <p className="error" role="alert">{t.errors[error as keyof typeof t.errors] || t.errors.unknown}</p>}
    {recovery && <div className="voice-recovery">
      <label htmlFor="voice-recovery">{t.recovery}</label>
      <textarea id="voice-recovery" value={recovery} disabled={disabled} onChange={e => setRecovery(e.target.value)} />
      <p className="field-help">{t.recoveryHint}</p>
      <button type="button" className="mic-button" disabled={disabled || !recovery.trim() || recoveredText.length > 10000} onClick={recover}>{t.insertRecovery}</button>{" "}
      <button type="button" className="text-button" disabled={disabled} onClick={() => setRecovery("")}>{t.discardRecovery}</button>
    </div>}
    {(error || supported === false) && <div className="field-help"><p>{t.fallback}</p><p>{t.windowsFallback} <a href="https://support.microsoft.com/en-us/accessibility/windows/use-voice-typing-to-talk-instead-of-type-on-your-pc" target="_blank" rel="noreferrer">{t.windowsHelp}</a></p></div>}
    {diagnostic && <details className="field-help"><summary>{t.diagnostic}</summary><code>{diagnostic}</code></details>}
  </div>;
}
