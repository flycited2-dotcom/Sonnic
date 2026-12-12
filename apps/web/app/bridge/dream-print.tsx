import {track} from "./events";
import { useEffect, useRef } from "react";

// Render only when opened. No image service receives the title or dream.
export function DreamPrint({title, download, motifs}: {title:string; download:string;motifs:string}) {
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
      // Hand-drawn silhouettes from the reading. No image, text or title leaves this device.
      ctx.fillStyle="#1d1838";
      const scene=(motifs+" "+title).toLowerCase();
      if(/поезд|вагон|электрич|train|railway/.test(scene)){
        ctx.fillRect(0,1045,1080,18);
        for(let x=45;x<1080;x+=130)ctx.fillRect(x,1060,12,120);
        for(let x=88;x<980;x+=180){
          ctx.beginPath();ctx.roundRect(x,972,174,68,12);ctx.fill();
          ctx.fillRect(x+14,1034,146,11);
          ctx.fillStyle="#ffdea1";
          for(let j=0;j<5;j++)ctx.fillRect(x+13+j*31,985,21,24);
          ctx.fillStyle="#1d1838";
        }
      } else if(/дом|окн|house|home|window/.test(scene)){
        ctx.fillRect(690,914,180,185);
        ctx.fill(new Path2D("M660 918L777 811L899 918Z"));
        ctx.fillRect(833,838,20,74);
        ctx.fillStyle="#ffe0ac";
        for(const x of [710,735,798,823])for(const y of [936,969])ctx.fillRect(x,y,21,29);
      } else if(/озер|озёр|мор[ея]|вод[аыеу]|ocean|lake|water|sea/.test(scene)){
        ctx.fillStyle="#433657";ctx.fillRect(0,962,1080,225);
        for(let i=0;i<110;i++){
          ctx.fillStyle=i%3?"#ffdab272":"#ceb9d250";
          ctx.fillRect(512+(random()-.5)*310,965+random()*210,12+random()*80,2+random()*4);
        }
      } else if(/птиц|попуга|полет|полёт|bird|parrot|fly/.test(scene)){
        for(const [x,y,k] of [[292,660,1],[440,724,.8],[220,790,.6]]){
          ctx.save();ctx.translate(x,y);ctx.scale(k,k);
          ctx.fill(new Path2D("M-70 -17 Q-28 -27 0 0 Q28 -35 65 -36 Q15 -15 0 18 Q-24 -6 -70 -17"));ctx.restore();
        }
      }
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
  },[title,motifs]);
  function save(){
    track("illustration");
    const link=document.createElement("a");
    link.download="sonnic.png";
    link.href=ref.current!.toDataURL();
    link.click();
  }
  return <div><canvas ref={ref} width={1080} height={1350} aria-label={title}/>
    <button type="button" className="secondary" onClick={save}>{download}</button></div>;
}
