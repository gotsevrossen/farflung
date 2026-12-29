import countries from './countries.json';

/* Distances follow Farflung: a perfect five-pin expedition is 500 km. */
export const TIERS = [
  {name:'Common', points:40, color:'#8A9095'},
  {name:'Uncommon', points:55, color:'#1F9D6B'},
  {name:'Rare', points:70, color:'#2B63D9'},
  {name:'Elusive', points:85, color:'#8E45CF'},
  {name:'Farflung', points:100, color:'#F5B700'},
] as const;
export const GEM=TIERS[4].points;
export const MAX_SCORE=GEM*5;
export type Answer = {country:string; points:number; fact:string};
export type Question = {id:string; prompt:string; category:string; rule:string; source:string; answers:Answer[]};
/* `answers` stays empty until all five pins are down, so the list never reaches the browser early. */
export type Result = {question:string; country:string|null; points:number; fact:string; answers:Answer[]; source:string};
export type Expedition = {id:string; mode:'practice'|'daily'|'ai'; questions:Question[]; results:Result[]; createdAt:number};
export type PublicGame = {id:string; mode:Expedition['mode']; token:string; questions:Omit<Question,'answers'>[]; results:Result[]};
const countryCodes=new Set(countries.map(c=>c.code));

export function validateQuestions(value:unknown):Question[] {
  if(!value || typeof value!=='object' || !('questions' in value) || !Array.isArray(value.questions) || value.questions.length!==5) throw new Error('An expedition must contain exactly five questions.');
  const prompts=new Set<string>();
  return value.questions.map((q:unknown,i:number)=>{
    if(!q || typeof q!=='object')throw new Error('Invalid question.');
    const v=q as Record<string,unknown>;
    for(const key of ['prompt','category','rule','source'])if(typeof v[key]!=='string'||!(v[key] as string).trim()||(v[key] as string).length>(key==='source'?1000:650))throw new Error(`Invalid question ${key}.`);
    if(!/^https:\/\//.test(v.source as string))throw new Error('A source URL is required.');
    const normalized=(v.prompt as string).trim().toLowerCase();if(prompts.has(normalized))throw new Error('Repeated prompt.');prompts.add(normalized);
    if(!Array.isArray(v.answers)||v.answers.length<3||v.answers.length>60)throw new Error('Each question needs 3–60 accepted countries.');
    const seen=new Set<string>();
    const answers=v.answers.map((a:unknown)=>{
      if(!a||typeof a!=='object')throw new Error('Invalid answer.');
      const answer=a as Answer;
      if(!countryCodes.has(answer.country)||seen.has(answer.country))throw new Error('Unknown or duplicated country.');
      if(!TIERS.some(t=>t.points===answer.points))throw new Error('Invalid point value.');
      if(typeof answer.fact!=='string'||answer.fact.length<8||answer.fact.length>800)throw new Error('An answer needs a short factual explanation.');
      seen.add(answer.country);return {country:answer.country,points:answer.points,fact:answer.fact};
    });
    if(!answers.some(a=>a.points===GEM))throw new Error('Every question needs a Farflung answer.');
    return {id:`q${i+1}`,prompt:(v.prompt as string).trim(),category:v.category as string,rule:v.rule as string,source:v.source as string,answers};
  });
}

export function scoreAnswer(game:Expedition,country:string|null):Result {
  if(game.results.length>=game.questions.length)throw new Error('This expedition is already complete.');
  if(country!==null&&!countryCodes.has(country))throw new Error('Select a recognized country.');
  const question=game.questions[game.results.length];
  const match=question.answers.find(a=>a.country===country);
  return {question:question.prompt,country,points:match?.points||0,fact:match?.fact||(country?`Not an answer to this one. ${question.rule}`:'No country was pinned in time.'),answers:question.answers,source:question.source};
}

export function publicGame(game:Expedition,token:string):PublicGame {
  return {id:game.id,mode:game.mode,token,questions:game.questions.map(({answers:_,...q})=>q),results:game.results.length===game.questions.length?game.results:game.results.map(hideAnswers)};
}
export const hideAnswers=(result:Result):Result=>({...result,answers:[]});

function seedNumber(seed:string){let n=2166136261;for(const c of seed)n=Math.imul(n^c.charCodeAt(0),16777619);return n>>>0;}
function shuffle<T>(seed:string,items:T[]):T[]{
  let n=seedNumber(seed)||1;const random=()=>{n^=n<<13;n^=n>>>17;n^=n<<5;return(n>>>0)/4294967296;};
  const shuffled=[...items];for(let i=shuffled.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[shuffled[i],shuffled[j]]=[shuffled[j],shuffled[i]];}return shuffled;
}
/* Practice avoids today's daily prompts and the ones just played, as long as enough remain. */
export function practiceQuestions(seed:string,bank:Question[],avoid:string[]=[]):Question[]{
  const skip=new Set(avoid),shuffled=shuffle(seed,bank);
  return [...shuffled.filter(q=>!skip.has(q.prompt)),...shuffled.filter(q=>skip.has(q.prompt))].slice(0,5);
}
/* Days since the first daily; day 1 is 2026-11-16. */
export const dailyNumber=(date:string)=>Math.round((Date.parse(`${date}T00:00:00Z`)-Date.parse('2026-11-16T00:00:00Z'))/86400000)+1;
/* The bank is dealt out five at a time and reshuffled when it runs out, so nothing repeats within a cycle. */
export function dailyQuestions(date:string,bank:Question[]):Question[]{
  const days=Math.floor(bank.length/5),day=dailyNumber(date)-1,cycle=Math.floor(day/days),slot=day-cycle*days;
  return shuffle(`daily-cycle-${cycle}`,bank).slice(slot*5,slot*5+5);
}
/* Consecutive days played, counting back from today, or from yesterday if today is still open. */
export function streak(dates:string[],today:string):number{
  const played=new Set(dates.map(dailyNumber));let day=dailyNumber(today);if(!played.has(day))day--;
  let n=0;while(played.has(day)){n++;day--;}return n;
}
