import {resourceTypeIcon} from './resource-type-icon.js';
import {isWorkspaceRoot} from '../services/workspace-structure.js';
import {esc} from '../core/utils.js';
import '../styles/components/resource-icon.css';
export function resourceIcon(resource,context='list'){
 const root=isWorkspaceRoot(resource.id),icon=root&&resource.id!=='Home'?resourceTypeIcon(resource.name,'workspace-root'):resourceTypeIcon(resource.type,'item',resource.name);
 const tone=resource.id==='folder-drafts'?'drafts':['Workspace','workspace-repos'].includes(resource.id)?'root-folder':root?'neutral':['Folder','Git folder'].includes(resource.type)?'folder':'neutral';
 return icon.replace('class="icon"',`class="icon asset-type-glyph workspace-resource-icon" data-icon-tone="${tone}" data-icon-context="${esc(context)}" data-resource-type="${esc(resource.type)}"`);
}
