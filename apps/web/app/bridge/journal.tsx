import {useEffect,useState} from "react";
import {track} from "./events";
import {ReadingDetails, type Deep} from "./full-reading";

export type Reading = {title:string;summary:string;key_connection:string;reflection_question:string;symbols:{label:string;evidence:string}[]};
type Item={key:string;date:number;reading:Reading;story:string;deep?:Deep};
const prefix="sonnic.journal.v1.";
function readJournal(){
  const items:Item[]=[];
  for(const key of Object.keys(localStorage).filter(k=>k.startsWith(prefix))){
    try{
      const data=JSON.parse(localStorage.getItem(key) || "null");
      const r=data?.reading;
      if(Number.isFinite(data?.date) && [data?.story,r?.title,r?.summary,r?.key_connection,r?.reflection_question].every(x=>typeof x==="string")
          && Array.isArray(r?.symbols)&&r.symbols.every((s:{label:string})=>typeof s?.label==="string"))
        items.push({...data,key,deep:[data.deep?.connection,data.deep?.alternative,data.deep?.practice]
          .every(x=>typeof x==="string")?data.deep:undefined});
    }catch{ /* A broken record must not block other entries. */ }
  }
  return items.sort((a,b)=>b.date-a.date);
}

function reminder(){
  const date=new Date();
  date.setDate(date.getDate()+1);
  const day=[date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("");
  const event=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Sonnic//Morning//RU","BEGIN:VEVENT",
    "UID:morning-"+day+"@sonrazbor.ru","DTSTAMP:"+new Date().toISOString().replace(/[-:]/g,"").split(".")[0]+"Z",
    "DTSTART:"+day+"T080000","DURATION:PT5M","RRULE:FREQ=DAILY;COUNT=7","SUMMARY:Sonnic",
    "URL:https://sonrazbor.ru/bridge","BEGIN:VALARM","TRIGGER:PT0S","ACTION:DISPLAY","DESCRIPTION:Sonnic",
    "END:VALARM","END:VEVENT","END:VCALENDAR",""].join("\r\n");
  const link=document.createElement("a");
  link.href=URL.createObjectURL(new Blob([event],{type:"text/calendar;charset=utf-8"}));
  link.download="sonnic.ics";link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

export function Journal({ru,id,reading,story,deep}:{ru:boolean;id:string|null;reading?:Reading|null;story?:string|null;deep?:Deep}){
  const [items,setItems]=useState<Item[]>([]);
  const [failed,setFailed]=useState(false);
  const [remove,setRemove]=useState("");
  useEffect(()=>{
    function refresh(){try{setItems(readJournal());setFailed(false);}catch{setFailed(true);}}
    refresh();
    window.addEventListener("storage",refresh);
    return ()=>window.removeEventListener("storage",refresh);
  },[]);
  const saved=items.some(i=>i.key===prefix+id);
  function save(){
    if(!reading||!id||saved)return;
    try{
      localStorage.setItem(prefix+id,JSON.stringify({date:Date.now(),story:story??"",reading,deep}));
      setItems(readJournal());setFailed(false);track("save");
    }catch{setFailed(true);}
  }
  function forget(key:string){
    try{
      localStorage.removeItem(key);
      setItems(readJournal());setRemove("");setFailed(false);
    }catch{setFailed(true);}
  }
  const counts=new Map<string,number>();
  for(const item of items.filter(i=>i.date>=Date.now()-30*86400000)){
    const labels=new Set(item.reading.symbols.map(s=>s.label.trim().toLowerCase()));
    labels.forEach(label=>counts.set(label,(counts.get(label)??0)+1));
  }
  const repeated=[...counts].filter(([,n])=>n>1).sort((a,b)=>b[1]-a[1]).slice(0,5);
  if(!reading&&!items.length)return null;
  return <section className="journal" aria-label={ru?"Мои сны":"My dreams"}>
    {reading&&<><button className="secondary" disabled={saved} onClick={save}>
      {saved?(ru?"Сохранено в дневнике":"Saved in journal"):(ru?"Сохранить на этом устройстве":"Save on this device")}
    </button>
    <p className="field-help">{ru?"Сон и разбор будут видны в этом браузере без пароля. Удаление с сервера не удаляет копию в дневнике.":"Anyone using this browser can read the saved entry. Server deletion keeps the local copy."}</p></>}
    {failed&&<p role="alert">{ru?"Не удалось обновить дневник. Проверьте доступ к памяти браузера.":"Browser storage unavailable. Check your settings."}</p>}
    {!!items.length&&<details className="journal-list"><summary>{ru?"Мои сны":"My dreams"} ({items.length})</summary>
      <p className="field-help">{ru?"Копии доступны только в этом браузере. При очистке данных сайта они исчезнут. Удаление из дневника не удаляет запись на сервере.":"Local copies disappear when site data is cleared. Removing a local entry keeps its server copy."}</p>
      {!!repeated.length&&<p>{ru?"Повторяющиеся образы за 30 дней":"Repeated images in the last 30 days"} — {repeated.map(([label,count])=>label+" × "+count).join(", ")}</p>}
      <button className="text-button" onClick={reminder}>{ru?"Скачать напоминание для календаря на 7 дней, 08:00":"Download a calendar reminder for 7 days at 8 am"}</button>
      {items.map(i=><details key={i.key}><summary><small>{new Date(i.date).toLocaleDateString(ru?"ru":"en")}</small> · {i.reading.title}</summary>
        <p>{i.story}</p><p><strong>{i.reading.summary}</strong></p><p>{i.reading.key_connection}</p><p>{i.reading.reflection_question}</p>
        {i.deep&&<ReadingDetails text={i.deep} ru={ru} brief={i.reading.key_connection}/>}
        {remove===i.key?<><button className="secondary danger" onClick={()=>forget(i.key)}>{ru?"Подтвердить удаление":"Confirm removal"}</button>
        <button className="text-button" onClick={()=>setRemove("")}>{ru?"Отмена":"Cancel"}</button></>:<button className="text-button" onClick={()=>setRemove(i.key)}>{ru?"Удалить из дневника":"Remove from journal"}</button>}
      </details>)}
    </details>}
  </section>;
}

export function Feedback({ru,id}:{ru:boolean;id:string}){
  const [vote,setVote]=useState("");
  useEffect(()=>{try{setVote(sessionStorage.getItem("sonnic.vote."+id)??"");}catch{}},[id]);
  function rate(choice:"helpful"|"missed"){
    setVote(choice);track(choice);
    try{sessionStorage.setItem("sonnic.vote."+id,choice);}catch{}
  }
  return <div className="reading-vote" role="group" aria-label={ru?"Оценка разбора":"Rate this reading"}>
    {vote?<span role="status">{ru?"Спасибо за оценку":"Thanks for your feedback"}</span>:<>
      <button className="secondary" onClick={()=>rate("helpful")}>{ru?"Откликнулось":"Helpful"}</button>
      <button className="secondary" onClick={()=>rate("missed")}>{ru?"Не откликнулось":"Missed the mark"}</button>
    </>}
  </div>;
}

export function Example({ru}:{ru:boolean}){
  return <details className="reading-example">
    <summary>{ru?"Посмотреть пример разбора":"See an example reading"}</summary>
    <p><em>{ru?"«Я опоздал на поезд и вдруг почувствовал облегчение».":"“I missed my train and suddenly felt relieved.”"}</em></p>
    <p>{ru?"Возможно, вам хочется передышки, которую трудно разрешить себе самому. Подсказка здесь — облегчение после опоздания. Поезд уже ушёл, и больше не нужно решать, стоит ли ехать. Похожее чувство бывает, когда кто-то отменяет встречу, от которой вы сами не решались отказаться.":"Perhaps you want a break but find it hard to give yourself permission. The relief matters. Once the train has left, the decision is out of your hands. This might feel familiar if someone cancels plans you found hard to turn down."}</p>
    <p><strong>{ru?"Что вас больше обрадовало — конец спешки или отмена поездки?":"Was the relief about no longer rushing or no longer going?"}</strong></p>
  </details>;
}
