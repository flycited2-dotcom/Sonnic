type Goal = "start"|"mic"|"voice_done"|"submit"|"result"|"helpful"|"missed"|"save"|"repeat"|"deep"|"checkout"|"paid"|"delivered"|"illustration"|"repeat_paid";

// Only fixed names go to Metrika. Never pass the result, job, or user input.
export function track(event:Goal) {
  try {
    const client=window as Window & {ym?:(id:number,method:string,name:string)=>void};
    if(location.hostname==="sonrazbor.ru" && location.pathname==="/bridge" )
      client.ym?.(114113725,"reachGoal","sonnic_"+event);
  } catch { /* Analytics must not block submission or payment. */ }
}

export function attribution(){
  const url=new URL(location.href);
  const source=url.searchParams.get("utm_source");
  if(url.hash || url.search !== "?utm_source="+source || !source || !["vk","ok","dzen","rutube","telegram","youtube","max","pinterest","tiktok","instagram","facebook","direct","home","library"].includes(source))return {};
  return {source,campaign:"pilot"};
}

export function shown(id:string) {
  try {
    if(sessionStorage.getItem("sonnic.lastShown")===id)return;
    sessionStorage.setItem("sonnic.lastShown",id);
    track("result");
    const previous=localStorage.getItem("sonnic.hadResult");
    if(previous==="yes")track("repeat");
    localStorage.setItem("sonnic.hadResult","yes");
  } catch { /* Storage is optional. */ }
}
