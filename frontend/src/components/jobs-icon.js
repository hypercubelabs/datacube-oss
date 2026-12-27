import icons from '../core/jobs-icons.json' with {type:'json'};
import {resourceTypeIcon} from './resource-type-icon.js';
export function jobsIcon(name){const type={job:'Job',etlPipeline:'ETL pipeline',ingestionPipeline:'Ingestion pipeline'}[name];return type?resourceTypeIcon(type,'jobs'):`<span class="icon" aria-hidden="true">${icons[name]||''}</span>`;}
