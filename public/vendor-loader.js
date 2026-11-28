const pending=new Map();
export function loadVendor(url){
  if(pending.has(url))return pending.get(url);
  const promise=new Promise((resolve,reject)=>{const s=document.createElement('script');s.src=url;s.onload=resolve;s.onerror=()=>{pending.delete(url);s.remove();reject(new Error('This feature could not load. Refresh the page and try again.'))};document.head.append(s)});
  pending.set(url,promise);return promise;
}