import express from 'express';
import bcrypt from 'bcryptjs';
import {q,tx} from '../db.js';
import {authRequired,requireAdmin,PERMISSIONS,audit} from '../auth.js';
import {bad,validDate} from '../customer-service.js';
const router=express.Router();
router.use(authRequired,requireAdmin);
const grantable=PERMISSIONS.filter(p=>p[0]!=='employees.manage').map(([code,label,portal])=>({code,label,portal}));
function validate(body,creating=false){
 if(creating || body.name!==undefined){if(!String(body.name||'').trim())throw bad('Employee name is required');}
 if(creating || body.email!==undefined){if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email||'')))throw bad('Enter a valid email');}
 if((creating || body.password) && String(body.password||'').length<8)throw bad('Use a password with at least 8 characters');
 if(body.join_date)validDate(body.join_date);
 if(body.permissions!==undefined && (!Array.isArray(body.permissions)||body.permissions.some(p=>!grantable.some(g=>g.code===p))))throw bad('Invalid employee permission');
}
router.get('/permissions',(req,res)=>res.json(grantable));
router.get('/employees',async(req,res,next)=>{try{res.json((await q(`SELECT u.id,u.name,u.email,u.phone,u.is_active,u.last_login_at,e.employee_code,e.designation,to_char(e.join_date,'YYYY-MM-DD') AS join_date,
 COALESCE((SELECT json_agg(permission_code) FROM user_permissions WHERE user_id=u.id),'[]') AS permissions,
 (SELECT count(*)::int FROM assigned_tasks WHERE assigned_to=u.id AND status<>'done') AS open_tasks
 FROM users u LEFT JOIN employees e ON e.user_id=u.id WHERE u.role='employee' ORDER BY u.name`)).rows);}catch(e){next(e);}});
router.post('/employees',async(req,res,next)=>{try{
 const b=req.body;validate(b,true);const hash=await bcrypt.hash(b.password,10);
 const employee=await tx(async c=>{
  if((await c.query('SELECT 1 FROM users WHERE lower(email)=lower($1)',[b.email.trim()])).rowCount)throw bad('Email already exists',409);
  const u=(await c.query("INSERT INTO users(name,email,password_hash,role,phone) VALUES($1,$2,$3,'employee',$4) RETURNING id,name,email,is_active",[b.name.trim(),b.email.trim().toLowerCase(),hash,b.phone||null])).rows[0];
  await c.query('INSERT INTO employees(user_id,employee_code,designation,join_date,phone) VALUES($1,$2,$3,$4,$5)',[u.id,b.employee_code||null,b.designation||null,b.join_date||null,b.phone||null]);
  for(const p of new Set(b.permissions||[]))await c.query('INSERT INTO user_permissions(user_id,permission_code) VALUES($1,$2)',[u.id,p]);
  return u;
 });await audit(req,'create_employee','users',employee.id,{email:employee.email,permissions:b.permissions||[]});res.status(201).json(employee);
}catch(e){if(e.code==='23505')e=bad('Email or employee code already exists',409);next(e);}});
router.put('/employees/:id',async(req,res,next)=>{try{
 const b=req.body;validate(b);const hash=b.password?await bcrypt.hash(b.password,10):null;
 await tx(async c=>{
 const u=(await c.query("SELECT * FROM users WHERE id=$1 AND role='employee' FOR UPDATE",[req.params.id])).rows[0];if(!u)throw bad('Employee not found',404);
 const email=b.email===undefined?u.email:b.email.trim().toLowerCase();
 if((await c.query('SELECT 1 FROM users WHERE lower(email)=lower($1) AND id<>$2',[email,u.id])).rowCount)throw bad('Email already exists',409);
 await c.query('UPDATE users SET name=$1,email=$2,phone=$3,password_hash=$4,is_active=$5,updated_at=now() WHERE id=$6',[b.name?.trim()??u.name,email,b.phone??u.phone,hash||u.password_hash,b.is_active??u.is_active,u.id]);
 const profile=(await c.query('SELECT * FROM employees WHERE user_id=$1',[u.id])).rows[0]||{};
 await c.query(`INSERT INTO employees(user_id,employee_code,designation,join_date,phone,is_active) VALUES($1,$2,$3,$4,$5,$6)
 ON CONFLICT(user_id) DO UPDATE SET employee_code=EXCLUDED.employee_code,designation=EXCLUDED.designation,join_date=EXCLUDED.join_date,phone=EXCLUDED.phone,is_active=EXCLUDED.is_active,updated_at=now()`,[u.id,b.employee_code===undefined?profile.employee_code:(b.employee_code||null),b.designation??profile.designation,b.join_date===undefined?profile.join_date:(b.join_date||null),b.phone??u.phone,b.is_active??u.is_active]);
 if(b.permissions!==undefined){await c.query('DELETE FROM user_permissions WHERE user_id=$1',[u.id]);for(const p of new Set(b.permissions))await c.query('INSERT INTO user_permissions(user_id,permission_code) VALUES($1,$2)',[u.id,p]);}
 });await audit(req,'update_employee','users',req.params.id,{permissions:b.permissions,is_active:b.is_active,password_changed:!!hash});res.json({ok:true});
}catch(e){if(e.code==='23505')e=bad('Email or employee code already exists',409);next(e);}});
export default router;
