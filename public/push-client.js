export async function enablePush(patientId){
  if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window))throw Error('This browser does not support background reminders.');
  if(await Notification.requestPermission()!=='granted')throw Error('Allow notifications in your browser to receive background reminders.');
  await navigator.serviceWorker.register('/kw-push.js');
  const registration=await navigator.serviceWorker.ready;
  const response=await fetch('/api/push/key');if(!response.ok)throw Error('The reminder service is unavailable.');
  const {publicKey}=await response.json();
  const key=Uint8Array.from(atob(publicKey.replaceAll('-','+').replaceAll('_','/')),s=>s.charCodeAt(0));
  const subscription=await registration.pushManager.getSubscription()||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  const save=await fetch('/api/push/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({endpoint:subscription.endpoint,patientId})});
  if(!save.ok)throw Error((await save.json()).error||'Background reminders could not be enabled.');
}