import {ingestionPage} from '../components/ingestion.js';
import {ingestionState} from '../actions/ingestion.js';
export function pageIngestion(){return ingestionPage(ingestionState());}
