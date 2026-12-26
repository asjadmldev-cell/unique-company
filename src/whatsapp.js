import { q } from './db.js';
import { indiaToday, upcomingEvents, phoneNumber, bad } from './customer-service.js';

export function greetingText(kind, values) {
  const { customer_name, child_name, occasion, store_name, invoice_no, total } = values;
  if (kind === 'birthday') return `Hi ${customer_name}! 🎉 Wishing ${child_name} a very happy birthday! May the year be full of little adventures and big smiles. With love, ${store_name}. Thank you for being part of our family!`;
  if (kind === 'birthday_reminder') return `Hi ${customer_name}! 🎂 ${child_name}'s birthday is coming up on ${values.event_date}. Sending warm wishes from ${store_name} for a wonderful celebration!`;
  if (kind === 'celebration_reminder') return `Hi ${customer_name}! ${occasion} is coming up on ${values.event_date}. Sending warm wishes from ${store_name} for a wonderful celebration!`;
  if (kind === 'celebration') return `Hi ${customer_name}! 🎉 Warm wishes for ${occasion} from all of us at ${store_name}. Thank you for celebrating life's special moments with us!`;
  if (kind === 'receipt') return `Hi ${customer_name}, thank you for shopping with ${store_name}! Your receipt ${invoice_no} totals INR ${total}. We appreciate your support. Keep this message for your records.`;
  return `Welcome, ${customer_name}! 🎉 Thank you for becoming a valued member of the ${store_name} family. We're happy to be part of your little one's journey. Here's to many happy moments together!`;
}
export async function enqueue(client, {customer,kind,key,values={},invoiceId=null,date=indiaToday(),userId=null,text=null}) {
  if(!customer.whatsapp_opt_in || !customer.mobile) return null;
  const store=(await client.query("SELECT value FROM business_settings WHERE key='business_name'")).rows[0]?.value || 'Unique Kids Zone';
  const parameters={...values,customer_name:customer.name,store_name:store};
  return (await client.query(`INSERT INTO whatsapp_outbox(customer_id,invoice_id,kind,dedupe_key,recipient,parameters,preview,scheduled_for,created_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(dedupe_key) DO NOTHING RETURNING *`,
    [customer.id,invoiceId,kind,key,phoneNumber(customer.mobile),JSON.stringify(parameters),text||greetingText(kind,parameters),date,userId])).rows[0] || null;
}
export async function prepareCelebrations(client = {query:q}, today=indiaToday()) {
  const settings=Object.fromEntries((await client.query("SELECT key,value FROM business_settings WHERE key IN ('birthday_reminder_days','celebration_reminders_enabled')")).rows.map(s=>[s.key,s.value]));
  if(settings.celebration_reminders_enabled==='false') return {prepared:0};
  const lead=Math.max(0,Math.min(30,Number(settings.birthday_reminder_days)||0));
  const events=await upcomingEvents(lead,today);
  let prepared=0;
  for(const event of events) {
    if(event.days_away!==0 && event.days_away!==lead) continue;
    const kind=event.days_away>0?event.kind+'_reminder':event.kind;
    const customer={id:event.customer_id,name:event.customer_name,mobile:event.mobile,whatsapp_opt_in:event.whatsapp_opt_in};
    const row=await enqueue(client,{customer,kind,key:`${kind}:${event.id}:${event.next_date}`,date:today,values:{child_name:event.title,occasion:event.title,event_date:event.next_date}});
    if(row) prepared++;
  }
  return {prepared};
}
export function startCelebrationScheduler() {
  let busy=false;
  const tick=async()=>{if(busy)return;busy=true;try{await prepareCelebrations();}catch(e){console.error('Celebration reminders:',e.message);}finally{busy=false;}};
  tick();
  const timer=setInterval(tick,60000);timer.unref();
  return ()=>clearInterval(timer);
}
export async function messageRecord(id) {
  const row=(await q(`SELECT o.*,to_char(o.scheduled_for,'YYYY-MM-DD') AS scheduled_date,c.name AS customer_name,c.mobile,c.whatsapp_opt_in,c.deleted_at
    FROM whatsapp_outbox o JOIN customers c ON c.id=o.customer_id WHERE o.id=$1`,[id])).rows[0];
  if(!row) throw bad('Message not found',404);
  if(row.deleted_at || !row.whatsapp_opt_in || !row.mobile) throw bad('This customer has not opted in to WhatsApp messages');
  return row;
}
