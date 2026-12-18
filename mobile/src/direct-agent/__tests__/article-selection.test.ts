import { savedAiArticlePageIntent, savedArticleToolIntent, selectSavedAiArticles } from "../article-selection";

test("saved AI articles: 7 calendar days including today, not rolling 168 hours", () => {
  const at = new Date(2026,10,6,23,57,0);
  const i = savedArticleToolIntent("ИИ","last7days","saved",at);
  expect(i).toMatchObject({topic:"ai",dateMode:"saved",startLocal:"2026-10-31",endLocal:"2026-11-06"});
  expect(i?.savedFrom).toBe(new Date(2026,9,31).toISOString());
  expect(i?.savedBefore).toBe(new Date(2026,10,7).toISOString());
});

test("current week starts on local Monday, even across year", () => {
  const i = savedArticleToolIntent("AI","thisweek","saved",new Date(2027,0,1,15));
  expect(i?.startLocal).toBe("2026-12-28");
  expect(i?.endLocal).toBe("2027-01-01");
});

test.each(["автомобили","ремонт автомобиля","MiniLM","EmbeddingGemma 2"])(
  "literal topic uses the exact phrase %s",topic=>{
    expect(savedArticleToolIntent(topic,"thisweek","saved")).toMatchObject({topic,queryTerms:[topic],dateMode:"saved"});
  });
test.each(["ИИ","AI","нейросети","LLM"])("synonyms retain the same local terms: %s",topic=>{
  expect(savedArticleToolIntent(topic,"last7days","saved")).toMatchObject({
    topic:"ai",queryTerms:expect.arrayContaining(["нейросеть","искусственный интеллект"])});
});

test("week boundaries include the last day and distinguish publication from saving",()=>{
  const at=new Date(2026,10,6,23,59);
  expect(savedArticleToolIntent("автомобили","thisweek","published",at))
    .toMatchObject({dateMode:"published",topic:"автомобили",publicationFrom:"2026-11-02",publicationBefore:"2026-11-07"});
  expect(savedArticleToolIntent("автомобили","thisweek","saved",at)).not.toHaveProperty("publicationFrom");
  expect(savedArticleToolIntent("ИИ","last7days","saved",new Date(NaN))).toBeNull();
});

test("9A5c: next page retains the original publication period across changes of today's date",()=>{
  const page=savedAiArticlePageIntent({kind:"saved_topic_links",topic:"автомобили",
    queryTerms:["автомобили"],dateMode:"published",
    savedFrom:"2026-10-31T00:00:00.000Z",savedBefore:"2026-11-07T00:00:00.000Z",
    startLocal:"2026-10-31",endLocal:"2026-11-06"});
  expect(page).toMatchObject({dateMode:"published",topic:"автомобили",
    publicationFrom:"2026-10-31",publicationBefore:"2026-11-07"});
});

test("9A5c: incomplete publication bounds must never silently widen the search",async()=>{
  const valid=savedArticleToolIntent("ИИ","last7days","published",new Date(2026,10,6))!;
  await expect(selectSavedAiArticles("guest",{...valid,publicationFrom:undefined}))
    .rejects.toThrow("invalid_catalog_publication_window");
});

test.each([
  ["автомобили кроме электромобилей","saved","last7days"],
  ["несуществующая/тема","saved","last7days"],
  ["ИИ без ссылок","saved","last7days"],
  ["ИИ опубликованные","saved","last7days"],
  ["????","saved","thisweek"],
  ["ИИ","unknown","last7days"],
  ["ИИ","published","month"],
  ["ИИ".repeat(50),"saved","last7days"],
])("9T1 rejects unsupported fields: %s", (topic,mode,period)=>{
  expect(savedArticleToolIntent(topic,period,mode,new Date(2026,10,6))).toBeNull();
});
