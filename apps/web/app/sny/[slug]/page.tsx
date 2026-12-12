import {notFound} from "next/navigation";
import topics from "../topics.json";
import {readings} from "../readings";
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
  return {title:item.title+" · Sonnic",description:readings[item.slug]?.answer ?? item.meaning,alternates:{canonical:"https://sonrazbor.ru/sny/"+item.slug}};
}
export default async function Scene(props:Props){
  const item=await topic(props);
  const reading=readings[item.slug];
  const related=topics.filter(row=>reading?.related.includes(row.slug));
  return <main className="dream-library">
    <nav><a className="library-home" href="/bridge?utm_source=library">☾ sonnic.</a><a href="/sny">Все истории</a></nav>
    <article>
      <h1>{item.title}</h1>
      {reading && <p>{reading.answer}</p>}
      <p className="library-label">Вымышленный сон</p>
      <blockquote>{item.scene}</blockquote>
      <h2>Возможное объяснение</h2>
      <p>{item.meaning}</p>
      <h2>Вопрос к себе</h2>
      <p>{item.question}</p>
      {reading?.sections.map(({heading,paragraphs})=>
        <section key={heading}>
          <h2>{heading}</h2>
          {paragraphs.map(text=><p key={text}>{text}</p>)}
        </section>
      )}
      {reading && <>
        <h2>Как разобрать свой сон</h2>
        <p>{reading.exercise}</p>
      </>}
    </article>
    <a className="library-start" href="/bridge?utm_source=library">Попробовать разбор</a>
    <p className="library-note">У образа нет единственного значения. Эта история служит примером для размышления и ничего не предсказывает.</p>
    {related.length>0 && <aside>
      <h2>Похожие сюжеты</h2>
      <ul>{related.map(row=><li key={row.slug}><a href={"/sny/"+row.slug}>{row.title}</a></li>)}</ul>
    </aside>}
  </main>;
}
