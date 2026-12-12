import {useState} from "react";
import {api} from "../../lib/api";
import {track} from "./events";
export type Deep={connection:string;alternative:string;practice:string};
export type Offer={mode:"preview"|"sandbox";rub?:number;status?:string;reading?:Deep};

export function FullReading({offer,id,ru,refresh}:{offer:Offer;id:string;ru:boolean;refresh:()=>void}){
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [open,setOpen]=useState(false);
  const text=offer.reading;
  const pending=["creating","pending"].includes(offer.status??"");
  const closed=["refunded","canceled"].includes(offer.status??"");
  async function pay(){
    if(busy)return;
    setBusy(true);setFailed(false);
    try{
      const data=await api<{status:string;redirect?:string}>("/bridge/jobs/"+id+"/checkout",{method:"POST"});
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
      <summary>{ru?"Открыть три части разбора":"Explore all three parts"}</summary>
      <h4>{ru?"Что меняет смысл сна":"The detail that matters"}</h4><p>{text.connection}</p>
      <h4>{ru?"Другой возможный смысл":"Another possible reading"}</h4><p>{text.alternative}</p>
      <h4>{ru?"Что можно заметить сегодня":"What to notice today"}</h4><p>{text.practice}</p>
    </details>:closed?<p>{ru?"Тестовый заказ закрыт.":"Test order closed."}</p>:<>
      <p>{ru?"Связь деталей, альтернативная трактовка и наблюдение на сегодня. Тестовый магазин, без списания денег.":"A closer look, another interpretation and an observation for today. Test shop, no real charge."}</p>
      <button className="primary" onClick={()=>void pay()} disabled={busy}>
        {busy?(ru?"Проверяем…":"Checking…"):pending?(ru?"Проверить тестовый платёж":"Check test payment"):(ru?"Тестовая оплата":"Test checkout")+" · "+offer.rub+" ₽"}
      </button>
      {failed&&<p role="alert">{ru?"Статус не подтверждён. Проверьте этот заказ ещё раз.":"Status unconfirmed. Check the same order again."}</p>}
    </>}
  </section>;
}
