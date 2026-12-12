import {notFound} from "next/navigation";
import topics from "../topics.json";
import "../library.css";

export const dynamicParams=false;
export function generateStaticParams(){return topics.map(({slug})=>({slug}));}
type Props={params:Promise<{slug:string}>};
async function topic({params}:Props){
  const {slug}=await params;
  return topics.find(row=>row.slug===slug)??notFound();
}
export async function generateMetadata(props:Props){
  const item=await topic(props);
  return {title:item.title+" · Sonnic",description:item.meaning,alternates:{canonical:"https://sonrazbor.ru/sny/"+item.slug}};
}
export default async function Scene(props:Props){
  const item=await topic(props);
  return <main className="dream-library">
    <nav><a className="library-home" href="/bridge?utm_source=library">☾ sonnic.</a><a href="/sny">Все истории</a></nav>
    <article>
      <h1>{item.title}</h1>
      <p className="library-label">Вымышленный сон</p>
      <blockquote>{item.scene}</blockquote>
      <h2>Возможное объяснение</h2>
      <p>{item.meaning}</p>
      <h2>Вопрос к себе</h2>
      <p>{item.question}</p>
    </article>
    <a className="library-start" href="/bridge?utm_source=library">Попробовать разбор</a>
    <p className="library-note">У образа нет единственного значения. Эта история служит примером для размышления и ничего не предсказывает.</p>
  </main>;
}
