import { describeSourceProvenance, validSourceCoverage, validTelegramTextObservation } from "../source-provenance";

test.each([
  ["https://www.example.org/article","url_only","example.org · ссылка без текста страницы"],
  ["https://example.org/article","web_text_unverified","example.org · текст страницы"],
  ["https://example.org/sound.mp3","file_downloaded","example.org · скачанный файл"],
  ["https://t.me/public_news/123","telegram_post_text_only","t.me · текст публичного поста"],
  // The mark of a read post on another site proves nothing.
  ["https://example.org/story","telegram_post_text_only","example.org · ссылка"],
  ["https://example.org/old",undefined,"example.org · ссылка"],
])("one source line says only what was read: %s %s",(sourceUrl,coverage,title)=>{
  expect(describeSourceProvenance({sourceUrl,coverage})).toEqual({title,url:sourceUrl});
  expect(validSourceCoverage(coverage)).toBe(coverage!==undefined);
});

test("shared material without a link has a line and no button",()=>{
  expect(describeSourceProvenance({sourceRef:"android-share"})).toEqual({title:"Получено через «Поделиться»"});
  expect(describeSourceProvenance({sourceRef:"device-import"})).toBeNull();
});

test("source card: private/invalid/untrusted URLs are never external buttons",()=>{
  for (const raw of ["http://example.org/a","https://127.0.0.1/","https://example.local/a",
    "file:///data/secret","https://user:pw@example.org/"]) {
    expect(describeSourceProvenance({sourceUrl:raw})).toBeNull();
  }
});

test("MSG-6.C: verified HTML data-post observation is accepted",()=>{
  const observation={messageKey:"public_news/123",
    textSha256:"a".repeat(64),textLength:24,
    evidence:"telegram_html_data_post_v1" as const};
  const url="https://t.me/public_news/123";
  expect(validTelegramTextObservation(url,"telegram_post_text_only",observation)).toBe(true);
});
test("MSG-6.C: URL syntax, other message or unverified body cannot impersonate HTML observation",()=>{
  const observation={messageKey:"public_news/123",textSha256:"b".repeat(64),
    textLength:12,evidence:"telegram_html_data_post_v1" as const};
  for(const [url,coverage,obs] of [
    ["https://t.me/public_news/123","url_only",observation],
    ["https://t.me/public_news/124","telegram_post_text_only",observation],
    ["https://example.org/story","telegram_post_text_only",observation],
    ["https://t.me/public_news/123","telegram_post_text_only",{...observation,textSha256:"wrong"}],
    ["https://t.me/public_news/123","telegram_post_text_only",{...observation,evidence:"guessed"}],
    ["https://t.me/public_news/123","telegram_post_text_only",{...observation,textLength:60001}],
  ] as const){
    expect(validTelegramTextObservation(url,coverage,obs)).toBe(false);
  }
});
