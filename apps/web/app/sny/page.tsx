import topics from "./topics.json";
import {readings} from "./readings";
import "./library.css";

export const metadata={title:"Сны и их детали · Sonnic",description:"Двадцать вымышленных историй о снах с примерами разбора и вопросами к себе.",alternates:{canonical:"https://sonrazbor.ru/sny"}};
export default function Library(){
  return <main className="dream-library">
    <a className="library-home" href="/bridge?utm_source=library">☾ sonnic.</a>
    <h1>Сны и их детали</h1>
    <p>Один образ может напомнить разным людям о совершенно разных вещах. В этих вымышленных историях попробуйте найти действие или чувство, которое меняет смысл сна.</p>
    <h2>Подробные разборы</h2>
    <ul>{topics.filter(item=>readings[item.slug]).map(item=><li key={item.slug}><a href={"/sny/"+item.slug}>{item.title}</a></li>)}</ul>
    <h2>Короткие примеры</h2>
    <ul>{topics.filter(item=>!readings[item.slug]).map(item=><li key={item.slug}><a href={"/sny/"+item.slug}>{item.title}</a></li>)}</ul>
    <a className="library-start" href="/bridge?utm_source=library">Попробовать разбор</a>
  </main>;
}
