import {indiaToday,validDate,bad} from './customer-service.js';
export function receiptDate(value,now=new Date()){
 const today=indiaToday();const day=value?validDate(value):today;
 if(day>today)throw bad('Receipt date cannot be in the future');
 const time=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(now);
 return {day,instant:new Date(`${day}T${time}+05:30`).toISOString()};
}
