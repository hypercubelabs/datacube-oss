import {parentPort,workerData} from 'node:worker_threads';
import type {LogicalColumn} from '@datacube/contracts-ts';
import type {ReadLimits} from './snapshot-read-limits.ts';
import {decodeSnapshotParquet} from './snapshot-parquet.ts';

const port=parentPort;if(!port)throw new Error('worker required');
const {bytes,columns,budget,limits}=workerData as {bytes:Uint8Array;columns:LogicalColumn[];budget:number;limits:ReadLimits};
try{
 for await(const event of decodeSnapshotParquet(bytes,columns,budget,limits)){
  port.postMessage(event);
  await new Promise<void>(resolve=>port.once('message',()=>resolve()));
 }
 port.postMessage({kind:'done'});
}catch{port.postMessage({kind:'error'});}
port.close();
