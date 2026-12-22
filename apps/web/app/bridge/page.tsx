"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Example, Feedback, Journal, type Reading as Reflection } from "./journal";
import { attribution, track, shown } from "./events";
import { FullReading, type Offer } from "./full-reading";
import { DreamPrint } from "./dream-print";
import { VoiceInput, VoiceLanguage } from "../../components/voice-input";
import { api, ApiError, type Locale } from "../../lib/api";
import en from "../../messages/bridge-en.json";
import ru from "../../messages/bridge-ru.json";
import "./bridge.css";

type Result = { offer?:Offer; reflection: Reflection | null; safe_message: string | null; locale: string; outcome: string; origin_verified: false; data_class: "synthetic" | "personal" };
type Snapshot = { job_id: string; state: string; attempt: number; error: string | null; data_class: "synthetic" | "personal"; dream_text: string | null; candidate: Result | null; result: Result | null; output_sha256: string | null; can_retry: boolean };
type Processing = { processing_provider?: string; processing_transport?: string };
type Config = Processing & { cases: {id: string; dream_text: string; locale: Locale}[]; personal_input_enabled: boolean; synthetic_only: boolean; automatic_dispatch: boolean; worker_state: string; chatgpt_connected: boolean; processor_connected?: boolean };
type UiLocale = "ru" | "en";

const messages = { ru, en };
function providerFor(value: Processing | null) {
  if(value?.processing_provider==="openai"&&value.processing_transport==="openai_api")return "openai";
  if(value?.processing_provider==="xai"&&value.processing_transport==="xai_api")return "xai";
  if(value?.processing_provider==="chatgpt"&&value.processing_transport==="chatgpt_browser")return "chatgpt";
  return null;
}
function lookup(values: Record<string,string>, key: string, fallback: string) {
  return values[key] || fallback;
}

function DisclosureLabel({children}: {children: ReactNode}) {
  return <><span className="bridge-disclosure-label">{children}</span><svg className="bridge-disclosure-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M6 12h12"/><path className="bridge-disclosure-vertical" d="M12 6v12"/></svg></>;
}

type ResultCopy = { printLabel: string; download: string; resultDetails: string; resultDetailsHelp: string; questionLabel: string; questionHelp: string; connectionTitle: string; evidenceTitle: string };

function Card({value,copy}: {value: Result; copy: ResultCopy}) {
  const reflection = value.reflection;
  return <article className="result-card bridge-answer" lang={value.locale.split("-")[0]}>
    {reflection ? <>
      <h2>{reflection.title}</h2>
      <div className="bridge-summary">{reflection.summary.split(/\n\s*\n/).filter(paragraph=>paragraph.trim()).map((paragraph,index)=><p key={index}>{paragraph}</p>)}</div>
      <div className="bridge-question"><h3>{copy.questionLabel}</h3><p className="reflection-question">{reflection.reflection_question}</p><p className="field-help">{copy.questionHelp}</p></div>
      <p id="bridge-details-help" className="field-help bridge-details-help">{copy.resultDetailsHelp}</p>
      <details className="bridge-result-details"><summary aria-describedby="bridge-details-help"><DisclosureLabel>{copy.resultDetails}</DisclosureLabel></summary><div className="bridge-details-panel"><div className="connection"><h3>{copy.connectionTitle}</h3><p>{reflection.key_connection}</p></div>{reflection.symbols.length>0&&<><h3>{copy.evidenceTitle}</h3><div className="symbols">{reflection.symbols.map((symbol,index)=><span className="symbol" key={index}>{symbol.label}<small>«{symbol.evidence}»</small></span>)}</div></>}</div></details>
      {value.outcome==="reflection"&&<details className="dream-print">
        <summary><DisclosureLabel>{copy.printLabel}</DisclosureLabel></summary>
        <DreamPrint motifs={reflection.symbols.map(s=>s.label).join(" ")} title={reflection.title} download={copy.download}/>
      </details>}
    </> : <p>{value.safe_message}</p>}
  </article>;
}

const ESTIMATE_SECONDS=40;
function rememberStart(id:string){
  try{sessionStorage.setItem("sonnic.bridge.wait",JSON.stringify([id,Date.now()]));}catch{}
}
function WaitEstimate({id,ru}:{id:string;ru:boolean}){
  const [seconds,setSeconds]=useState(ESTIMATE_SECONDS);
  useEffect(()=>{
    let start=Date.now();
    try{
      const saved=JSON.parse(sessionStorage.getItem("sonnic.bridge.wait")??"null");
      if(saved?.[0]===id&&Number.isFinite(saved[1])&&saved[1]<=start)start=saved[1];
      else rememberStart(id);
    }catch{}
    function tick(){
      const elapsed=Math.max(0,Math.floor((Date.now()-start)/1000));
      setSeconds(Math.max(0,ESTIMATE_SECONDS-elapsed));
      if(elapsed>=ESTIMATE_SECONDS)clearInterval(timer);
    }
    const timer=setInterval(tick,1000);
    tick();
    document.addEventListener("visibilitychange",tick);
    return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",tick);};
  },[id]);
  return <div className="wait-estimate">
    {seconds>0?<><span>{ru?"До ответа примерно":"Estimated time left"}</span>
      <strong role="timer" aria-live="off">0:{String(seconds).padStart(2,"0")}</strong>
      <progress value={ESTIMATE_SECONDS-seconds} max={ESTIMATE_SECONDS} aria-hidden="true"/>
    </>:<span role="status">{ru?"Нужно чуть больше времени. Ответ появится здесь автоматически.":"Taking a little longer. Your reading will appear here automatically."}</span>}
  </div>;
}

export default function BridgePage() {
  const [uiLocale,setUiLocale]=useState<UiLocale>("ru");
  const [localeLoaded,setLocaleLoaded]=useState(false);
  const [config,setConfig]=useState<Config|null>(null);
  const provider=providerFor(config);
  const base=messages[uiLocale];
  const copy=provider==="openai"?base.openai:provider==="xai"?base.xai:provider==="chatgpt"?null:base.unconfigured;
  const t={...base,...copy,states:{...base.states,...copy?.states},errors:{...base.errors,...copy?.errors}};
  const processorConnected=provider!==null&&config?.processor_connected===true;
  const [dreamText,setDreamText]=useState("");
  const [spokenDraft,setSpokenDraft]=useState<string|null>(null);
  const visibleStory=spokenDraft??dreamText;
  useEffect(()=>{
    if(spokenDraft===null)return;
    const field=document.querySelector<HTMLTextAreaElement>("#bridge-dream");
    if(field)field.scrollTop=field.scrollHeight;
  },[spokenDraft]);
  const [wakeEmotion,setWakeEmotion]=useState("");
  const [locale,setLocale]=useState<Locale>("ru-RU");
  const [speechOverride,setSpeechOverride]=useState<string|null>(null);
  const [recognitionLocale,setRecognitionLocale]=useState<string|null>(null);
  const [consent,setConsent]=useState(false);
  const [voiceBusy,setVoiceBusy]=useState(false);
  const [jobId,setJobId]=useState<string|null>(null), [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [revision,setRevision]=useState(0), [busy,setBusy]=useState(false);
  const [errorCode,setErrorCode]=useState(""), [deletedNotice,setDeletedNotice]=useState(false);
  const [actionErrorCode,setActionErrorCode]=useState("");
  const [unavailable,setUnavailable]=useState(false), [configRevision,setConfigRevision]=useState(0);
  const [configError,setConfigError]=useState(false);
  const resultRef=useRef<HTMLElement>(null);
  const flowRef=useRef<HTMLElement>(null);
  const completedHelpRef=useRef<HTMLDetailsElement>(null);
  const hasResult=Boolean(snapshot?.result);
  const requestKey=useRef<{fingerprint:string; key:string}|null>(null);
  const generation=useRef(0), operation=useRef(false);
  const consentScope=useRef<string|null>(null);

  // The server-rendered fields may already contain a paste before React attaches.
  // Leave their live values in the DOM until the first client commit adopts them.
  const adoptStory=useCallback((el:HTMLTextAreaElement|null)=>{
    if(el?.value) setDreamText(el.value);
  },[]);
  const adoptEmotion=useCallback((el:HTMLInputElement|null)=>{
    if(el?.value) setWakeEmotion(el.value);
  },[]);
  const started=useRef(false);
  function startInput(){
    if(!started.current){started.current=true;track("start");}
  }
  useEffect(()=>{
    // A paste into the server-rendered field may predate the change handler.
    if(config && dreamText.trim())startInput();
  },[config,dreamText]);
  useEffect(()=>{
    if(snapshot?.result?.reflection && snapshot.job_id===jobId)shown(snapshot.job_id);
  },[snapshot,jobId]);

  function fail(value: unknown) {
    const code=value instanceof ApiError?value.code:"unknown";
    setErrorCode(code);
    if(code==="session_required"||code==="job_not_found") {setUnavailable(true);setSnapshot(null);}
    if(code==="provider_changed") {setConsent(false);requestKey.current=null;setConfig(value=>value?{...value,processor_connected:false}:null);setConfigRevision(value=>value+1);}
  }
  useEffect(()=>{try{const saved=localStorage.getItem("sonnic.bridge.uiLocale");if(saved==="ru"||saved==="en"){setUiLocale(saved);setLocale(saved==="ru"?"ru-RU":"en-US");}}catch{}setLocaleLoaded(true);},[]);
  useEffect(()=>{
    document.documentElement.lang=uiLocale;
    const updateTitle=()=>{if(document.title!==t.documentTitle)document.title=t.documentTitle;};
    updateTitle();
    // Next applies static layout metadata during hydration. Keep the visible
    // tab title aligned with the client-side language after those mutations.
    const timer=setTimeout(updateTitle,0);
    const observer=new MutationObserver(updateTitle);
    observer.observe(document.head,{childList:true,subtree:true,characterData:true});
    if(localeLoaded)try{localStorage.setItem("sonnic.bridge.uiLocale",uiLocale);}catch{}
    return()=>{clearTimeout(timer);observer.disconnect();};
  },[uiLocale,t.documentTitle,localeLoaded]);
  useEffect(()=>{ let stopped=false; let timer:ReturnType<typeof setTimeout>; async function poll(){try{const value=await api<Config>("/bridge/config");if(!stopped){const scope=JSON.stringify([value.processing_provider,value.processing_transport,value.synthetic_only,value.personal_input_enabled]);if(consentScope.current!==scope){setConsent(false);requestKey.current=null;consentScope.current=scope;}setConfig(value);setConfigError(false);}}catch{if(!stopped){setConfigError(true);setConfig(value=>value?{...value,chatgpt_connected:false,processor_connected:false}:null);}}finally{if(!stopped)timer=setTimeout(poll,10000);}} void poll(); return()=>{stopped=true;clearTimeout(timer);}; },[configRevision]);
  useEffect(()=>{
    const target=hasResult?resultRef.current:jobId?flowRef.current:null;
    if(!target)return;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"start",behavior:"instant"});
  },[jobId,hasResult]);
  useEffect(()=>{ try { const linked=new URLSearchParams(window.location.search).get("job"); const id=linked||sessionStorage.getItem("sonnic.bridge.job"); if(id&&/^[a-f0-9-]{36}$/i.test(id)){setJobId(id);sessionStorage.setItem("sonnic.bridge.job",id);window.history.replaceState(null,"","/bridge");} }catch{} },[]);
  useEffect(()=>{
    if(!jobId||busy||unavailable||snapshot?.state==="cancelled") return;
    const version=generation.current;
    let stopped=false; let timer:ReturnType<typeof setTimeout>;
    let failures=0;
    async function poll(){
      try {
        const next=await api<Snapshot>(`/bridge/jobs/${jobId}`);
        if(stopped||version!==generation.current)return;
        failures=0;setErrorCode("");setSnapshot(next);
        if(["queued","leased","awaiting_review"].includes(next.state))timer=setTimeout(poll,1500);
      }catch(value){
        if(stopped||version!==generation.current)return;
        fail(value);
        // Recover reads only; never recreate or retry the model job after a network error.
        if(value instanceof ApiError&&value.code==="connection_failed"&&failures<3){
          timer=setTimeout(poll,2000*2**failures++);
        }
      }
    }
    void poll(); return()=>{stopped=true;clearTimeout(timer);};
  },[jobId,revision,busy,unavailable]);

  function insertExample(){if(dreamText.trim()||document.querySelector<HTMLTextAreaElement>("#bridge-dream")?.value.trim())return;const wanted=uiLocale==="ru"?"ru-RU":"en-US";const sample=config?.cases.find(item=>item.locale===wanted)||config?.cases[0];if(sample){setDreamText(sample.dream_text);setLocale(sample.locale);setRecognitionLocale(null);requestKey.current=null;}}
  async function create(){
    const clean=dreamText.trim();
    if(operation.current||voiceBusy||clean.length<20||clean.length>10000||!consent||configError||!processorConnected)return;
    operation.current=true;generation.current++;setBusy(true);setErrorCode("");setActionErrorCode("");setDeletedNotice(false);
    try{
      await api("/sessions/guest",{method:"POST",body:JSON.stringify({locale,attribution:attribution()})});
      const fingerprint=JSON.stringify([clean,wakeEmotion.trim(),locale,recognitionLocale]);
      if(requestKey.current?.fingerprint!==fingerprint) requestKey.current={fingerprint,key:crypto.randomUUID()};
      const job=await api<{job_id:string}>("/bridge/jobs",{method:"POST",headers:{"Idempotency-Key":requestKey.current.key},body:JSON.stringify({personal_consent:provider==="openai"&&config?.personal_input_enabled&&!config.synthetic_only&&consent?"openai-2026-12":undefined,synthetic:config?.synthetic_only===true,expected_processing_provider:config?.processing_provider,expected_processing_transport:config?.processing_transport,dream:{dream_text:clean,wake_emotion:wakeEmotion.trim(),locale,content_language:recognitionLocale?.split("-")[0] ?? (locale==="ru-RU"?"ru":"en"),recognition_locale:recognitionLocale}})});
      rememberStart(job.job_id);track("submit");setJobId(job.job_id);setSnapshot(null);setUnavailable(false);
      try{sessionStorage.setItem("sonnic.bridge.job",job.job_id);window.history.replaceState(null,"","/bridge");}catch{}
    }catch(value){fail(value);}finally{operation.current=false;setBusy(false);}
  }
  async function action(name:"retry"|"delete"){
    if(operation.current||!jobId)return;
    if(name==="retry"&&(configError||!processorConnected||snapshot?.error==="submission_uncertain"))return;
    operation.current=true;generation.current++;setBusy(true);setErrorCode("");setActionErrorCode("");setDeletedNotice(false);
    try{
      const path=name==="delete"?`/bridge/jobs/${jobId}`:`/bridge/jobs/${jobId}/retry`;
      const next=await api<Snapshot>(path,{method:name==="delete"?"DELETE":"POST"});
      if(name==="retry")rememberStart(jobId);
      setSnapshot(next);
      if(name==="delete"){
        setDeletedNotice(true);
        try{sessionStorage.removeItem("sonnic.bridge.job");sessionStorage.removeItem("sonnic.bridge.wait");sessionStorage.removeItem(`sonnic.bridge.claim.${jobId}`);window.history.replaceState(null,"","/bridge");}catch{}
      }else setRevision(value=>value+1);
    }catch(value){
      const code=value instanceof ApiError?value.code:"unknown";
      setActionErrorCode(code);
      if(["session_required","job_not_found","provider_changed"].includes(code))fail(value);
    }finally{operation.current=false;setBusy(false);}
  }
  function refresh(){generation.current++;setErrorCode("");setRevision(value=>value+1);}
  function reset(){started.current=false;generation.current++;setJobId(null);setSnapshot(null);setUnavailable(false);requestKey.current=null;setErrorCode("");setActionErrorCode("");setDeletedNotice(false);setConsent(false);setDreamText("");setWakeEmotion("");setRecognitionLocale(null);try{sessionStorage.removeItem("sonnic.bridge.job");sessionStorage.removeItem("sonnic.bridge.wait");window.history.replaceState(null,"","/bridge");}catch{}}

  const uiVoiceLocale:Locale=uiLocale==="ru"?"ru-RU":"en-US";
  const cleanLength=visibleStory.trim().length;
  const submitBlocked=busy||voiceBusy||configError||!processorConnected||cleanLength<20||cleanLength>10000||!consent;
  const submitHelp=busy?t.saving:voiceBusy?t.submitRecording:
    configError?t.configError:!config?t.submitChecking:!processorConnected?t.submitUnavailable:
    cleanLength===0?"":cleanLength<20?t.submitTooShort.replace("{remaining}",String(20-cleanLength)):
    cleanLength>10000?t.submitTooLong:!consent?t.submitConsent:t.submitReady;
  const serviceHelp=<>
    <section id="how-it-works" className="bridge-about" aria-labelledby="bridge-about-title"><p className="eyebrow">{t.aboutEyebrow}</p><h2 id="bridge-about-title">{t.aboutTitle}</h2><div className="bridge-explainer">{t.aboutSteps.map((step,index)=><article key={step.title}><span>{String(index+1).padStart(2,"0")}</span><h3>{step.title}</h3><p>{step.body}</p></article>)}</div></section>
    <section className="bridge-faq" aria-label={t.faqAria}><h2>{t.faqTitle}</h2>{t.faqs.map(item=><details key={item.question}><summary><DisclosureLabel>{item.question}</DisclosureLabel></summary><p>{item.answer}</p></details>)}</section>
  </>;
  return <div className="site-shell bridge-shell">
    <a className="bridge-skip" href="#bridge-main">{t.skip}</a>
    <header className="header">
      <a className="brand" href="/" aria-label={t.homeAria}><svg className="brand-moon" aria-hidden="true" viewBox="0 0 48 48">
        <defs><linearGradient id="brand-light" x2="0.8" y2="1">
          <stop stopColor="#9565cb"/><stop offset="1" stopColor="#412366"/>
        </linearGradient></defs>
        <path fill="url(#brand-light)" d="M29 3a21 21 0 1 0 15 29A18 18 0 0 1 29 3Z"/>
        <path fill="#fff" opacity=".46" d="M7 25Q6 10 23 5Q10 10 7 25"/>
        <path fill="#a24e81" d="M34 7Q35 16 43 17Q35 18 34 27Q33 18 25 17Q33 16 34 7"/>
        <circle cx="43" cy="7" r="2" fill="#7951a0"/>
      </svg>sonnic.</a>
      <nav aria-label={t.navigationAria}>
        <a href="#how-it-works" onClick={()=>{if(completedHelpRef.current)completedHelpRef.current.open=true;}}>{t.howLink}</a><span><a href="/sny" target="_blank" rel="noreferrer">{t.beta}</a></span>
        <button type="button" className="bridge-language" disabled={voiceBusy} aria-label={t.switchLanguage} onClick={()=>{const next=uiLocale==="ru"?"en":"ru";setUiLocale(next);setSpeechOverride(null);setLocale(next==="ru"?"ru-RU":"en-US");requestKey.current=null;}}>{uiLocale==="ru"?"EN":"RU"}</button>
      </nav>
    </header>
    <main id="bridge-main">
      {!jobId&&config&&(config.synthetic_only||!config.personal_input_enabled||!processorConnected)&&<div className="mode-banner"><div>{(config.synthetic_only||!config.personal_input_enabled)&&<span>{t.bannerSynthetic}</span>}{config&&!processorConnected&&<span role="status">{config.automatic_dispatch?t.bannerUnavailable:t.bannerDisconnected}</span>}</div></div>}
      {errorCode&&jobId&&<p className="error" role="alert">{lookup(t.errors,errorCode,t.errorFallback)}</p>}
      {deletedNotice&&<p className="notice" role="status">{t.deletedNotice}</p>}
      {configError&&<div className="error" role="alert">{t.configError} <button className="text-button" onClick={()=>setConfigRevision(value=>value+1)}>{t.retryConnection}</button></div>}
      {!jobId?<div className="bridge-entry-grid">
        <aside className="bridge-intro"><p className="eyebrow">{t.introEyebrow}</p><h2>{t.introTitle}<br/><em>{t.introTitleEmphasis}</em></h2><p>{t.introBody}</p><div className="bridge-moon" aria-hidden="true">☾<span>✦</span></div><p className="field-help">{t.introHelp}</p></aside>
        <section className="input-card"><h1>{t.formTitle}</h1>
          <div className="bridge-field-head"><span>{t.bannerTitle}</span><button type="button" className="text-button" disabled={busy||voiceBusy||!config||Boolean(cleanLength)} onClick={insertExample}>{t.example}</button></div>
          <textarea id="bridge-dream" aria-label={t.dreamLabel} ref={adoptStory} value={visibleStory} rows={4} maxLength={10000} aria-describedby="bridge-limit" placeholder={t.dreamPlaceholder} readOnly={busy||voiceBusy} onChange={event=>{if(event.target.value.trim())startInput();setDreamText(event.target.value);requestKey.current=null;}}/>
          <div id="bridge-limit" className="field-help bridge-counter">{t.limit} <span>{cleanLength} / 10 000</span></div>
          <VoiceInput onDraft={setSpokenDraft} speechLanguage={speechOverride ?? uiVoiceLocale} locale={locale} uiLocale={uiVoiceLocale} text={dreamText} disabled={busy} onBusy={value=>{if(value){startInput();track("mic");}setVoiceBusy(value);}} onText={(text,language)=>{track("voice_done");setDreamText(text);setRecognitionLocale(language);requestKey.current=null;}}/>
          <details className="bridge-form-options"><summary><DisclosureLabel>{t.formOptions}</DisclosureLabel></summary><div className="bridge-option-fields">
          <label htmlFor="bridge-emotion">{t.emotionLabel} <small>{t.optional}</small></label><input id="bridge-emotion" ref={adoptEmotion} value={wakeEmotion} maxLength={120} placeholder={t.emotionPlaceholder} disabled={busy} onChange={event=>{setWakeEmotion(event.target.value);requestKey.current=null;}}/>
          <VoiceLanguage locale={uiVoiceLocale} language={speechOverride ?? uiVoiceLocale} disabled={busy||voiceBusy} onChange={setSpeechOverride}/>
          <label htmlFor="bridge-locale">{t.resultLanguage}</label><select id="bridge-locale" value={locale} disabled={busy||voiceBusy} onChange={event=>{setLocale(event.target.value as Locale);requestKey.current=null;}}><option value="ru-RU">{t.russian}</option><option value="en-US">{t.english}</option></select>
          </div></details>
          <label className="check-label privacy-check"><input type="checkbox" checked={consent} disabled={busy||configError||provider===null} onChange={event=>setConsent(event.target.checked)}/><span>{provider!==null&&config?.synthetic_only?t.syntheticConsent:""}{provider==="openai"&&config?.personal_input_enabled&&!config.synthetic_only?(uiLocale==="ru"?"Согласен на передачу текста внешнему сервису для автоматического разбора сна.":"I agree to send the text to an external service for an automated reading."):t.consent}</span></label>
          <p id="bridge-submit-help" className={submitBlocked?"field-help":"bridge-sr"} role="status">{submitHelp}</p>
          {errorCode&&<p id="bridge-submit-error" className="error" role="alert">{lookup(t.errors,errorCode,t.errorFallback)}</p>}
          <button className="primary" aria-describedby={`bridge-submit-help${errorCode?" bridge-submit-error":""}`} disabled={submitBlocked} onClick={()=>void create()}>{busy?t.saving:t.submit}</button>
          <details className="bridge-privacy-details"><summary><DisclosureLabel>{t.privacySummary}</DisclosureLabel></summary><p>{t.privacyDetails}</p><a href="/info" target="_blank" rel="noreferrer">{uiLocale==="ru"?"Условия и обработка данных":"Terms and data (Russian)"}</a></details>
          <Example ru={uiLocale==="ru"}/>
          <Journal ru={uiLocale==="ru"} id={null}/>
        </section>
      </div>:<>
        {snapshot?.result&&<section ref={resultRef} tabIndex={-1} className="bridge-result" aria-label={t.resultRegion}><h1>{t.resultTitle}</h1><Card value={snapshot.result} copy={t}/>
          {snapshot.result.outcome==="needs_context"&&snapshot.dream_text&&
            <button type="button" className="secondary" onClick={()=>{
              const previous=snapshot.dream_text;
              reset();
              setDreamText(previous||"");
              requestAnimationFrame(()=>{const el=document.querySelector<HTMLTextAreaElement>("#bridge-dream");el?.focus();el?.setSelectionRange(el.value.length,el.value.length);});
            }}>{uiLocale==="ru"?"Дополнить рассказ":"Add a detail"}</button>}
          {snapshot.result.offer&&<FullReading key={snapshot.job_id} id={snapshot.job_id} offer={snapshot.result.offer} brief={snapshot.result.reflection?.key_connection??""} ru={uiLocale==="ru"} refresh={refresh}/>}
          {snapshot.result.reflection&&<>
            <Feedback key={snapshot.job_id} id={snapshot.job_id} ru={uiLocale==="ru"}/>
            <Journal ru={uiLocale==="ru"} id={snapshot.job_id} story={snapshot.dream_text} reading={snapshot.result.reflection} deep={snapshot.result.offer?.reading}/>
          </>}<p className="field-help">{t.resultDisclaimer}</p></section>}
        <section ref={flowRef} tabIndex={-1} className={`input-card bridge-job-card${hasResult?" is-complete":""}`} aria-label={t.requestRegion}>
          {!hasResult&&<>
            <p className="eyebrow">{snapshot?.data_class==="personal"?t.personalEyebrow:t.testEyebrow}</p>
            <h1 aria-live="polite">{unavailable?t.unavailableTitle:snapshot?lookup(t.states,snapshot.state,snapshot.state):errorCode?t.statusLoadFailed:t.statusLoading}</h1>
            {snapshot?.error&&<p className="error" role="status">{lookup(t.errors,snapshot.error,t.snapshotErrorFallback)}</p>}
            {snapshot&&["queued","leased"].includes(snapshot.state)&&<ol className="bridge-progress" aria-label={t.progressAria}>{t.progressLabels.map((label,index)=><li key={label} aria-current={index===(snapshot.state==="queued"?0:1)?"step":undefined}><span aria-hidden="true">{index+1}</span>{label}</li>)}</ol>}
            {!errorCode&&snapshot&&["queued","leased"].includes(snapshot.state)&&
              <WaitEstimate key={snapshot.job_id} id={snapshot.job_id} ru={uiLocale==="ru"}/>}
          </>}
          {hasResult?<>
            <button className="secondary bridge-next-dream" disabled={busy} onClick={reset}>{t.newDream}</button>
            <details className="bridge-job-tools"><summary><DisclosureLabel>{t.dreamActions}</DisclosureLabel></summary><div className="bridge-job-tools-body">
              {snapshot?.dream_text&&<details className="bridge-original"><summary><DisclosureLabel>{t.originalDream}</DisclosureLabel></summary><p className="bridge-dream">{snapshot.dream_text}</p></details>}
              <button className="secondary danger" disabled={busy} onClick={()=>void action("delete")}>{t.delete}</button>
              {actionErrorCode&&<p className="error" role="alert">{lookup(t.errors,actionErrorCode,t.errorFallback)}</p>}
            </div></details>
          </>:<>
          {snapshot?.dream_text&&<details className="bridge-original"><summary><DisclosureLabel>{t.originalDream}</DisclosureLabel></summary><p className="bridge-dream">{snapshot.dream_text}</p><p className="muted">{t.attempt}: {snapshot.attempt} {t.attemptOf}</p></details>}
          <div className="bridge-actions">
            {!unavailable&&snapshot?.state!=="cancelled"&&<button className="secondary" disabled={busy} onClick={refresh}>{t.refresh}</button>}
            {snapshot&&["queued","leased","awaiting_review","completed","failed","expired"].includes(snapshot.state)&&<button className="secondary danger" disabled={busy} onClick={()=>void action("delete")}>{t.delete}</button>}
            {snapshot?.can_retry&&snapshot.error!=="submission_uncertain"&&<button className="secondary" disabled={busy||configError||!processorConnected} onClick={()=>void action("retry")}>{t.retry}</button>}
            {(unavailable||snapshot&&["completed","cancelled","failed","expired"].includes(snapshot.state))&&<button className="secondary" disabled={busy} onClick={reset}>{t.newDream}</button>}
          </div>{actionErrorCode&&<p className="error" role="alert">{lookup(t.errors,actionErrorCode,t.errorFallback)}</p>}</>}
        </section>
      </>}
      {hasResult?<details ref={completedHelpRef} className="bridge-completed-help"><summary><DisclosureLabel>{t.completedHelp}</DisclosureLabel></summary>{serviceHelp}</details>:serviceHelp}
    </main>
    <footer><span>{t.footerPrimary}</span>{uiLocale==="ru"&&<a href="/sny">Примеры разбора снов</a>}<span>{t.footerDisclaimer}</span></footer>
  </div>;
}
