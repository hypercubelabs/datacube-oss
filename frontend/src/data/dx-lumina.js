// DAT-8/DAT-9: Volatile state of front screens Palantir (abas, selections, drafts, open dialogues), plus presentation
// constants that these screens still matter. Data comes from the server (services/dx-real.js); here there is no demo log.
export const MAP_KIND={type:'Object type',action:'Action type',function:'Function',app:'Application',auto:'Automation'};
// Volatile screen status: never recorded; what the person creates goes to the server.
export const DX={
 ontology:{wizardStep:1,wizard:null,propSel:null,tab:'overview',linkView:'graph',q:''},
 explorer:{q:'',status:'Late',mode:'explore',sel:null,hq:'',g:{}},
 action:{open:false,values:{},error:'',editorTab:'overview',test:false,q:''},
 automate:{tab:'list',q:'',status:'',ev:0,step:0,wiz:{cond:'',fx:[],name:'',type:'order'},muted:{},edit:null},
 workshop:{sel:null,fStatus:'Late',fPrio:'',panelTab:'overview',widgetDlg:false,selWidget:null,review:null,q:''},
 quiver:{mode:'canvas',q:''},
 logic:{test:'',ran:false,modelOpen:{},toolMenu:null,modelDlg:null,mq:'',mHi:'',q:''},
 agent:{msgs:[],input:'',reasoning:null,ctx:'ontology',tab:'reasoning',q:''},
 ui:{dlg:null}
};
