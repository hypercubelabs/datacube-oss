import {S,store} from '../core/store.js';
import {renderHomeSearch} from './home-search-view.js';
export function homeSearch(){return renderHomeSearch(S.ui,{...store.get().homePreferences,mode:store.get().preferences?.homeMode});}
