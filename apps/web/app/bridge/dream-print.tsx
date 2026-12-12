import { useEffect, useRef } from "react";

// Render only when opened. No image service receives the title or dream.
export function DreamPrint({title, download}: {title:string; download:string}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const canvas=ref.current!;
    const container=canvas.closest("details")!;
    function draw(){
      if(!container.open)return;
      const ctx=canvas.getContext("2d");
      if(!ctx)return;
      const sky=ctx.createLinearGradient(0,0,0,1350);
      ["#1c173d","#524878","#ad87ab","#ffcba6","#705787"].forEach((color,i)=>sky.addColorStop(i/4,color));
      ctx.fillStyle=sky;
      ctx.fillRect(0,0,1080,1350);
      let seed=Array.from(title).reduce((a,c)=>(a*31+c.charCodeAt(0))>>>0,1);
      const random=()=> (seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
      ctx.fillStyle="#fff4dd";
      for(let i=0;i<230;i++){
        ctx.globalAlpha=.25+random()*.7;
        ctx.beginPath();
        ctx.arc(random()*1080,random()*900,random()*2.6,0,2*Math.PI);
        ctx.fill();
      }
      ctx.globalAlpha=1;
      ctx.shadowColor="#ffdcaa";
      ctx.shadowBlur=65;
      ctx.beginPath();
      ctx.arc(540,730,131,0,Math.PI*2);
      ctx.fill();
      ctx.shadowBlur=0;
      ["#876385","#584775","#302852","#211c40"].forEach((color,i)=>{
        ctx.fillStyle=color;
        ctx.beginPath();
        ctx.moveTo(0,1350);
        const phase=random()*Math.PI;
        for(let x=0;x<=1080;x+=3){
          ctx.lineTo(x,910+i*78+65*Math.sin(x/210+phase+i)+24*Math.cos(x/87+i)+random()*4);
        }
        ctx.lineTo(1080,1350);
        ctx.fill();
      });
      ctx.textAlign="center";
      ctx.fillStyle="#fffaf0";
      ctx.font="46px Georgia, serif";
      ctx.fillText("sonnic.",540,1260);
      ctx.font="60px Georgia, serif";
      const lines:string[]=[];
      let line="";
      for(const word of title.trim().split(/\s+/)){
        const next=line?line+" "+word:word;
        if(line && ctx.measureText(next).width>900){lines.push(line);line=word;}
        else line=next;
      }
      lines.push(line);
      const step=Math.min(76,460/lines.length);
      lines.forEach((text,i)=>ctx.fillText(text,540,315+(i-(lines.length-1)/2)*step,940));
    }
    draw();
    container.addEventListener("toggle",draw);
    return ()=>container.removeEventListener("toggle",draw);
  },[title]);
  function save(){
    const link=document.createElement("a");
    link.download="sonnic.png";
    link.href=ref.current!.toDataURL();
    link.click();
  }
  return <div><canvas ref={ref} width={1080} height={1350} aria-label={title}/>
    <button type="button" className="secondary" onClick={save}>{download}</button></div>;
}
