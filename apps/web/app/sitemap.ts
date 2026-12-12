import type {MetadataRoute} from "next";
import topics from "./sny/topics.json";

export default function sitemap():MetadataRoute.Sitemap {
  return ["/sny",...topics.map(({slug})=>"/sny/"+slug)].map(path=>({url:"https://sonrazbor.ru"+path}));
}
