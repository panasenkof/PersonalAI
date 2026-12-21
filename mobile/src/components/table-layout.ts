import { parseInline } from "./markdown-parse";

/** Shared by the chat and the modal. Distribute only spare room in proportion
 * to demand. A long cell can wrap, a short label shouldn't consume half the
 * screen. All rows use the very same pixel boundaries, including after resize. */
export function tableLayout(rows:string[][],viewport:number,fontScale:number,fontSize=15){
  const room=Math.max(0,Math.floor(viewport));
  const unit=Math.max(1,fontScale)*fontSize*0.58;
  const columns=rows[0].map((_,index)=>{
    let longest=0;
    for(const row of rows){
      const label=parseInline(row[index],{},true).map(s=>s.citation?"〔"+s.citation.index+"〕":s.text).join("");
      longest=Math.max(longest,label.length);
    }
    const width=(limit:number)=>Math.ceil(18+Math.max(4,Math.min(longest,limit))*unit);
    return {minimum:width(9),ideal:width(23)};
  });
  const min=columns.reduce((v,c)=>v+c.minimum,0);
  const ideal=columns.reduce((v,c)=>v+c.ideal,0);
  const total=Math.max(room,min);
  let edge=0;
  const widths=columns.map(({minimum,ideal:desired})=>{
    const start=Math.round(edge);
    edge+=total>=ideal ? desired+(total-ideal)/columns.length :
      minimum+(total-min)*(desired-minimum)/(ideal-min);
    return Math.round(edge)-start;
  });
  const overflow=room>0 && total>room;
  const pin=overflow && widths[0]<=room*0.45 && widths[0]+Math.max(...widths.slice(1))<=room;
  return {widths,total,overflow,pin};
}
