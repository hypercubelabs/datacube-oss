import {phrase} from '../core/i18n.js';
import {ic} from '../core/icons.js';
import {href} from '../core/routes.js';
import {S,store} from '../core/store.js';
import {homeSearch} from '../components/home-search.js';
import {resourceList} from '../components/resource-list.js';
import {renderHome} from './home-view.js';
const announcements=[[phrase('Converse with your data using natural language'),phrase('Try asking Tess which products sold the most in the sample bakery.'),phrase('Start conversing'),'genie-agents'],[phrase('Explore data and share insights with Notebooks'),phrase('Explore a dataset in a notebook, run a query and chart the results.'),phrase('Start exploring'),'workspace'],[phrase('Build your first AI agent'),phrase('Give an agent a task and choose the functions it can call.'),phrase('Start building'),'agents']];
export function pageHome(){const u=S.ui;return renderHome(u,store.get().homePreferences,homeSearch(),u.homeItems.length?resourceList(u.homeItems,{feedback:u.homeCategory==='Suggested'}):'',`<div class="announcements">${announcements.map(([title,description,cta,route])=>`<article class="announcement"><div class="announcement-title"><span class="rocket">${ic('rocket')}</span><strong>${title}</strong></div><p>${description}</p><a class="btn" href="${href(route)}">${cta} ${ic('external')}</a></article>`).join('')}</div>`);}
