import {NodeSqlite} from "../../../eval/evaluate";
import {SCHEMA_SQL} from "../storage";
import {SqliteMemoryRepository} from "../repository";
import type {TemporalBound,TemporalClaimCandidate} from "../temporal-claims";

jest.mock("expo-crypto",()=>({randomUUID:()=>require("node:crypto").randomUUID()}));

const month=(raw:string):TemporalBound=>({normalized:raw,precision:"month",raw,anchorDate:null,sourceTimeZone:null});

test.each([["теплица","плёнка","стекло"],["коллекция","антресоль","склад"]])(
  "R1: temporal readers, decision and Undo follow the whole current path (%s)",async(subjectId,first,second)=>{
  const db=new NodeSqlite(SCHEMA_SQL),repo=new SqliteMemoryRepository(db as never);
  try{
    const parent=await repo.createCollection({name:"Дом",slug:"house",sensitivity:"standard"});
    const child=await repo.createCollection({name:"Записи",slug:"notes",sensitivity:"standard"});
    await db.runAsync("UPDATE memory_collections SET parent_id=? WHERE id=?",[parent.id,child.id]);
    const access=(level:string)=>db.runAsync("UPDATE memory_collections SET sensitivity=? WHERE id=?",[level,parent.id]);
    const scope={subjectId,collectionId:child.id},role={predicate:"описание",context:"основной"};
    const stage=async(value:string,at:string)=>{
      const item=await repo.createEntity({collection_id:child.id,domain:"notes",payload:{body:value}});
      const claim:TemporalClaimCandidate={subjectId,...role,value,kind:"state",modality:"asserted",negated:false,
        cardinality:"single",occurredOrStarted:month(at),ended:null,endConfirmed:false,recordedAt:at+"-12T00:00:00.000Z",
        evidence:{entityId:item.id,recordVersion:1,quote:value,origin:"direct"}};
      return repo.stageTypedTemporalFact(claim);
    };
    await stage(first,"2025-01");
    const proposal=await stage(second,"2025-06");
    expect(proposal.proposalIds).toHaveLength(1);
    const counts=async()=>[
      (await repo.temporalReviewInbox({collectionId:child.id})).items.length,
      (await repo.temporalKnowledgeHistory({...scope,mode:"states"})).items.length,
      (await repo.temporalCandidatesAtDate({...scope,...role,validDate:"2025-07-04"})).items.length,
    ];
    expect(await counts()).toEqual([1,2,2]);
    const decision={proposalId:proposal.proposalIds[0],expectedProposalVersion:1,expectedIncomingClaimVersion:1,
      expectedPreviousClaimVersion:1,choice:"accept" as const,confirmedEnd:month("2025-06")};
    await access("secret");
    expect(await counts()).toEqual([0,0,0]);
    await expect(repo.decideTemporalChange(decision)).rejects.toThrow("temporal_review_not_available");
    await access("standard");
    const result=await repo.decideTemporalChange(decision);
    const fit=async(validDate:string)=>{
      const page=await repo.temporalCandidatesAtDate({...scope,...role,validDate});
      return Object.fromEntries(page.items.map(row=>[row.claim.value,row.timeFit]));
    };
    expect(await fit("2025-05-31")).toEqual({[first]:"potentially_applicable",[second]:"outside_date"});
    for(const day of ["2025-06-01","2025-06-15","2025-06-30"])
      expect(await fit(day)).toEqual({[first]:"boundary_uncertain",[second]:"boundary_uncertain"});
    expect(await fit("2025-07-01")).toEqual({[first]:"outside_date",[second]:"potentially_applicable"});
    const undo={proposalId:decision.proposalId,decisionId:result.decisionId,expectedProposalVersion:result.nextProposalVersion,
      expectedPreviousClaimVersion:2,expectedIncomingClaimVersion:1};
    await access("sensitive");
    await expect(repo.undoTemporalChange(undo)).rejects.toThrow("temporal_review_not_available");
    expect((await stage("другая версия","2025-09")).reviewScope).toBe("skipped_privacy");
    expect(await counts()).toEqual([0,0,0]);
    await access("standard");
    await repo.undoTemporalChange(undo);
    expect(await counts()).toEqual([1,3,3]);
  }finally{db.close();}
});
