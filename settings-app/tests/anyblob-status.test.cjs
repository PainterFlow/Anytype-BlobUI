const test=require('node:test');
const assert=require('node:assert/strict');

test('successful Anyblob refresh clears only the stale save warning',async()=>{
  const {SAVE_BUSY_STATUS,clearStaleSaveStatus}=await import('../ui/anyblob-status.js');
  assert.equal(clearStaleSaveStatus(SAVE_BUSY_STATUS),'');
  assert.equal(clearStaleSaveStatus('Could not save Anyblob.'),'Could not save Anyblob.');
  assert.equal(clearStaleSaveStatus('Remote access key copied.'),'Remote access key copied.');
});

test('integration status normalization maps backend states and update versions',async()=>{
  const {normalizeIntegrationStatus}=await import('../ui/anyblob-status.js');
  assert.deepEqual(normalizeIntegrationStatus({
    installed:true,enabled:true,version:'0.3.15',latestVersion:'1.4.0',updateAvailable:true,connection:'notInstalled'
  }),{version:'0.3.15',latestVersion:'1.4.0',connection:'not-installed',everConnected:false});
  assert.deepEqual(normalizeIntegrationStatus({
    version:'1.4.0',latestVersion:null,updateAvailable:false,connection:'disconnected',everConnected:true
  }),{version:'1.4.0',latestVersion:null,connection:'disconnected',everConnected:true});
  assert.deepEqual(normalizeIntegrationStatus(null,{enabled:true}),{version:null,latestVersion:null,connection:'disconnected',everConnected:false});
  assert.deepEqual(normalizeIntegrationStatus(null,{enabled:false}),{version:null,latestVersion:null,connection:'disabled',everConnected:false});
});
