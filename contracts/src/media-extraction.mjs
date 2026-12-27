import { arr, digest, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

export const mediaExtraction = {
  MediaExtractionRequest: obj({expectedDigest:digest,mode:en('auto','ocr','transcribe'),language:en('pt','en','auto')}),
  MediaExtraction: obj({id,objectId:id,property:id,sourceDigest:digest,mode:en('auto','ocr','transcribe'),language:en('pt','en','auto'),state:en('queued','running','succeeded','failed','stale'),createdAt:time,updatedAt:time,completedAt:nullable(time),extractorVersion:nullable(str(256)),error:nullable(en('unsupported','limit','timeout','unavailable','failed'))}),
  MediaExtractionPage: obj({items:arr(ref('MediaExtraction'),0,100),nextCursor:nullable(str(2048))}),
  MediaExtractionSegment: obj({index:int(0,100000),text:str(524288),method:en('embedded','ocr','asr'),page:int(1,20),startMillis:int(0,120000),endMillis:int(0,120000)},['page','startMillis','endMillis']),
  MediaExtractionSegmentPage: obj({items:arr(ref('MediaExtractionSegment'),0,100),nextCursor:nullable(str(2048))}),
};
