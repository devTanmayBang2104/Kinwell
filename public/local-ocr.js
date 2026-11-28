import {loadVendor} from './vendor-loader.js';
export function parsePrescription(text){
  const drafts=[];
  for(const line of text.split(/\r?\n/)){
    const row=line.replace(/^\s*(?:\d+[.)]|[•*\-]+|Rx\s*[:.])\s*/i,'').trim();
    const strength=row.match(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|µg|g|ml|units?|IU|%)\b/i);
    if(!strength||!strength.index)continue;
    const name=row.slice(0,strength.index).replace(/^(?:tablet|capsule|tab\.?|cap\.?)\s+/i,'').replace(/[\s,:–-]+$/,'').trim();
    if(name.length<2||name.length>95)continue;
    const frequency=row.slice(strength.index+strength[0].length).replace(/^[\s,:–-]+/,'').trim();
    drafts.push({name,strength:strength[0],frequency,sourceText:line.trim()});
  }
  return {drafts,text,reviewRequired:true}
}
export async function scanLocally(file,onProgress=()=>{}){
  if(!file||!/^image\/(jpeg|png|webp)$/i.test(file.type))throw Error('Choose a JPEG, PNG, or WebP image.');
  if(file.size>12*1024*1024)throw Error('Choose an image smaller than 12 MB.');
  await loadVendor('/vendor/ocr/tesseract.min.js');
  const root=new URL('/vendor/ocr/',location.href).href;
  const worker=await window.Tesseract.createWorker('eng',1,{workerPath:root+'worker.min.js',langPath:root,corePath:root+'tesseract-core-lstm.wasm.js',workerBlobURL:false,logger:m=>{if(m.status==='recognizing text')onProgress(Math.round(m.progress*100))}});
  try{const result=await worker.recognize(file);return parsePrescription(result.data.text||'')}finally{await worker.terminate()}
}