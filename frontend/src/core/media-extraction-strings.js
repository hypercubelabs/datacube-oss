import {phrase} from './i18n.js';
export const MEDIA = {
  title:phrase('Documents and media'), extract:phrase('Extract text'), transcribe:phrase('Transcribe'), refresh:phrase('Refresh'), reprocess:phrase('Extract again'),
  hint:phrase('Extract text from this file using its current access permissions. PDF, PNG, JPEG and PCM WAV are supported.'),
  load:phrase('View extracted text'), search:phrase('Search extracted text'), query:phrase('Find words in this file'), more:phrase('Load more'), empty:phrase('No extracted text matches this search.'),
  none:phrase('No extraction has been requested.'), failed:phrase('The file could not be processed. Check its format and limits, then try again.'),
  unavailable:phrase('This file changed or is no longer available. Refresh the object before continuing.'),
  requestFailed:phrase('The request could not be confirmed. Refresh to check its status.'),
  queued:phrase('Waiting to extract'), running:phrase('Extracting text'), succeeded:phrase('Text ready'), stale:phrase('The source file changed'),
  failedState:phrase('Extraction failed'), page:n=>phrase`Page ${n}`, time:(a,b)=>`${(a/1000).toFixed(1)}–${(b/1000).toFixed(1)} s`,
  embedded:phrase('PDF text'), ocr:phrase('Recognized text'), asr:phrase('Transcription'), language:phrase('Language'), auto:phrase('Detect language'), pt:phrase('Portuguese'), en:phrase('English'),
};
