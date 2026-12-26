import { q } from './db.js';
export const bad = (message, status = 400) => Object.assign(new Error(message), { status });
export function phoneNumber(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/[^\d+\s()-]/.test(raw)) throw bad('Enter a valid mobile number with country code');
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 10) digits = '91' + digits;
  if (!/^[1-9]\d{7,14}$/.test(digits)) throw bad('Enter a valid mobile number with country code');
  return digits;
}
export const indiaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export function validDate(value, past = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) throw bad('Enter a valid date');
  const d = new Date(value + 'T00:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== value) throw bad('Enter a valid date');
  if (past && value > indiaToday()) throw bad('Date of birth cannot be in the future');
  return value;
}
export function nextOccurrence(value, recurring, today = indiaToday()) {
  const original = String(value).slice(0, 10);
  if (!recurring) return original >= today ? original : null;
  const month = Number(original.slice(5, 7)), day = Number(original.slice(8, 10));
  let year = Math.max(Number(today.slice(0, 4)), Number(original.slice(0,4)));
  const occurrence = y => {
    const last = new Date(Date.UTC(y, month, 0)).getUTCDate();
    return `${y}-${String(month).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
  };
  if (occurrence(year) < today) year++;
  return occurrence(year);
}
export async function upcomingEvents(days = 30, today = indiaToday()) {
  const rows = (await q(`SELECT 'birthday' AS kind, ch.id, ch.customer_id, ch.name AS title,
      to_char(ch.date_of_birth,'YYYY-MM-DD') AS event_date, true AS recurring,
      c.name AS customer_name, c.mobile, c.whatsapp_opt_in
    FROM customer_children ch JOIN customers c ON c.id=ch.customer_id WHERE c.deleted_at IS NULL
    UNION ALL SELECT 'celebration', o.id, o.customer_id, o.title, to_char(o.event_date,'YYYY-MM-DD'), o.recurring,
      c.name,c.mobile,c.whatsapp_opt_in FROM customer_occasions o JOIN customers c ON c.id=o.customer_id WHERE c.deleted_at IS NULL`)).rows;
  return rows.map(r => {
    const next_date = nextOccurrence(r.event_date, r.recurring, today);
    return { ...r, next_date, days_away: next_date ? Math.round((Date.parse(next_date) - Date.parse(today)) / 86400000) : -1 };
  }).filter(r => r.days_away >= 0 && r.days_away <= days).sort((a,b) => a.next_date.localeCompare(b.next_date) || a.title.localeCompare(b.title));
}
export async function saveCustomer(client, body, id = null) {
  const name = String(body.name || '').trim();
  if (!name || name.length > 200) throw bad('Customer name is required (maximum 200 characters)');
  const mobile = phoneNumber(body.mobile);
  if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) throw bad('Enter a valid email address');
  if (body.whatsapp_opt_in && !mobile) throw bad('A mobile number is required for WhatsApp');
  if (mobile) {
    // Serialize customer creation for this normalized number, including concurrent POS saves.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['customer:' + mobile]);
    const duplicate = (await client.query(`SELECT id FROM customers WHERE deleted_at IS NULL AND id<>COALESCE($2,0)
      AND (regexp_replace(COALESCE(mobile,''),'[^0-9]','','g')=$1 OR
       (length(regexp_replace(COALESCE(mobile,''),'[^0-9]','','g'))=10 AND '91'||regexp_replace(mobile,'[^0-9]','','g')=$1))`, [mobile,id])).rows[0];
    if (duplicate) throw bad('This mobile number already belongs to a customer. Select the existing customer.', 409);
  }
  const children = body.children;
  const occasions = body.occasions;
  if (children !== undefined && (!Array.isArray(children) || children.length > 20)) throw bad('Add up to 20 children');
  if (occasions !== undefined && (!Array.isArray(occasions) || occasions.length > 30)) throw bad('Add up to 30 celebrations');
  for (const child of children || []) { if (!String(child.name || '').trim()) throw bad('Each child needs a name'); validDate(child.date_of_birth, true); }
  for (const event of occasions || []) { if (!String(event.title || '').trim()) throw bad('Each celebration needs a title'); validDate(event.event_date); }
  let customer;
  if (id) {
    const current = (await client.query('SELECT * FROM customers WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id])).rows[0];
    if (!current) throw bad('Customer not found',404);
    const optIn = body.whatsapp_opt_in === undefined ? current.whatsapp_opt_in : body.whatsapp_opt_in === true;
    if(optIn && !mobile)throw bad('A mobile number is required for WhatsApp');
    customer=(await client.query(`UPDATE customers SET name=$1,mobile=$2,email=$3,address=$4,notes=$5,whatsapp_opt_in=$6,
      whatsapp_consent_at=CASE WHEN $6 THEN COALESCE(whatsapp_consent_at,now()) ELSE NULL END,updated_at=now()
      WHERE id=$7 RETURNING *`,[name,mobile,body.email||null,body.address||null,body.notes||null,optIn,id])).rows[0];
  } else {
    customer=(await client.query(`INSERT INTO customers(name,mobile,email,address,notes,whatsapp_opt_in,whatsapp_consent_at)
      VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $6 THEN now() ELSE NULL END) RETURNING *`,[name,mobile,body.email||null,body.address||null,body.notes||null,body.whatsapp_opt_in===true])).rows[0];
  }
  // Preserve child/event IDs so annual message deduplication survives profile edits.
  for (const [items, table, columns] of [[children,'customer_children',['name','date_of_birth']],[occasions,'customer_occasions',['title','event_date','recurring']]]) {
    if (items === undefined) continue;
    const ids=[];
    for (const item of items) {
      const values=columns.map(k => k==='recurring' ? item[k]!==false : String(item[k]).trim());
      let row;
      if(item.id) {
        row=(await client.query(`UPDATE ${table} SET ${columns.map((c,i)=>`${c}=$${i+1}`).join(',')} WHERE id=$${values.length+1} AND customer_id=$${values.length+2} RETURNING id`,[...values,item.id,customer.id])).rows[0];
        if(!row) throw bad('This family record does not belong to the customer');
      } else row=(await client.query(`INSERT INTO ${table}(customer_id,${columns.join(',')}) VALUES($1,${values.map((_,i)=>'$'+(i+2)).join(',')}) RETURNING id`,[customer.id,...values])).rows[0];
      ids.push(row.id);
    }
    await client.query(`DELETE FROM ${table} WHERE customer_id=$1 AND NOT(id=ANY($2::int[]))`,[customer.id,ids]);
  }
  return customer;
}
