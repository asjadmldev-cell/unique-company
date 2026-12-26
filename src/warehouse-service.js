export const locationError = message => Object.assign(new Error(message), {status:400});
export function locationId(value) {
  if(value===null||value===undefined||value==='')return null;
  const id=Number(value);if(!Number.isSafeInteger(id)||id<=0)throw locationError('Choose a valid location');return id;
}
export async function validateLocation(client,rackId,shelfId) {
  rackId=locationId(rackId);shelfId=locationId(shelfId);
  if(shelfId&&!rackId)throw locationError('Choose the rack for this shelf');
  if(rackId){
    const r=await client.query(`SELECT r.id FROM racks r LEFT JOIN warehouses w ON w.id=r.warehouse_id
      WHERE r.id=$1 AND r.deleted_at IS NULL AND r.is_active AND (w.id IS NULL OR w.is_active)`,[rackId]);
    if(!r.rowCount)throw locationError('This rack or godown is unavailable');
  }
  if(shelfId&&!(await client.query('SELECT id FROM shelves WHERE id=$1 AND rack_id=$2 AND deleted_at IS NULL',[shelfId,rackId])).rowCount)throw locationError('This shelf does not belong to the selected rack');
  return {rackId,shelfId};
}
