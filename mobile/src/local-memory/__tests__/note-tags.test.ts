import { noteTagsFromPayload } from "../note-tags";
import { searchableStructuredText, memoryText } from "../search-index";

test("MSG-6: invalid labels cannot be written or indexed as arbitrary JSON",()=>{
  expect(noteTagsFromPayload({danger:"raw"})).toEqual([]);
  expect(noteTagsFromPayload(["ok", "#bad/path"])).toEqual([]);
  expect(noteTagsFromPayload(Array(13).fill("a"))).toEqual([]);
});

test("MSG-6: legacy metadata stays out of searchable text; authored body unchanged",()=>{
  const body={body:"Моя заметка о поездке",tags:["#Авто","ремонт"]};
  expect(memoryText(body)).toBe("Моя заметка о поездке");
  expect(searchableStructuredText(body)).toBe("");
  expect(searchableStructuredText({body:"",tags:["ok","/hidden"]})).not.toContain("hidden");
  expect(searchableStructuredText({body:"",tags:undefined})).toBe("");
});
