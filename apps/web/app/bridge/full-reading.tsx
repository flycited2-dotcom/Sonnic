import {useState} from "react";
import {api} from "../../lib/api";
import {track} from "./events";
export type Deep={connection:string;alternative:string;practice:string};
export type Offer={mode:"preview"|"sandbox";rub?:number;status?:string;reading?:Deep};

export function ReadingDetails({text,ru,brief}:{text:Deep;ru:boolean;brief:string}){
  // Keep the model's wording. Skip only a literal copy of the shorter paragraph.
  const first=brief.trim();
  const full=text.connection.trim();
  const connection=first && full.startsWith(first) && /^($|\s)/.test(full.slice(first.length))
    ? full.slice(first.length).trim() : full;
  return <>
    {connection&&<><h4>{ru?"Что меняет смысл сна":"The detail that matters"}</h4><p>{connection}</p></>}
    <h4>{ru?"Другой возможный смысл":"Another possible reading"}</h4><p>{text.alternative}</p>
    <h4>{ru?"Что можно заметить сегодня":"What to notice today"}</h4><p>{text.practice}</p>
  </>;
}

export function FullReading({offer,id,ru,refresh,brief}:{offer:Offer;id:string;ru:boolean;refresh:()=>void;brief:string}){
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [open,setOpen]=useState(false);
  const text=offer.reading;
  const pending=["creating","pending"].includes(offer.status??"");
  const closed=["refunded","canceled"].includes(offer.status??"");
  async function pay(sbp=false){
    if(busy)return;
    setBusy(true);setFailed(false);
    try{
      const data=await api<{status:string;redirect?:string}>("/bridge/jobs/"+id+"/checkout"+(sbp?"?method=sbp":""),{method:"POST"});
      if(data.status==="pending" && data.redirect){
        const url=new URL(data.redirect);
        if(url.protocol!=="https:"||!["yoomoney.ru","yookassa.ru"].includes(url.host))throw Error();
        location.assign(url.href);
      }else if(data.status==="pending"){setFailed(true);}
      else refresh();
    }catch{setFailed(true);}finally{setBusy(false);}
  }
  return <section className="full-reading">
    <h3>{ru?"Глубокий разбор":"In-depth reading"}</h3>
    {text?<details open={open} onToggle={e=>{
      const next=e.currentTarget.open;
      if(next&&!open)track("deep");
      setOpen(next);
    }}>
      <summary>{ru?"Ещё одна версия и практика на сегодня":"Another reading and a practice for today"}</summary>
      <ReadingDetails text={text} ru={ru} brief={brief}/>
    </details>:closed?<p>{ru?"Тестовый заказ закрыт.":"Test order closed."}</p>:<>
      <p>{ru?"Связь деталей, альтернативная трактовка и наблюдение на сегодня. Тестовый магазин, без списания денег.":"A closer look, another interpretation and an observation for today. Test shop, no real charge."}</p>
      <button className="primary" onClick={()=>void pay()} disabled={busy}>
        {busy?(ru?"Проверяем…":"Checking…"):pending?(ru?"Проверить тестовый платёж":"Check test payment"):(ru?"Тестовая оплата":"Test checkout")+" · "+offer.rub+" ₽"}
      </button>
      {!pending&&<button className="secondary" onClick={()=>void pay(true)} disabled={busy}>
        {ru?"Проверить СБП в тестовом магазине":"Test SBP in sandbox"}
      </button>}
      {failed&&<p role="alert">{ru?"Статус не подтверждён. Проверьте этот заказ ещё раз.":"Status unconfirmed. Check the same order again."}</p>}
    </>}
  </section>;
}
