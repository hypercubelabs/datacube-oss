import test from 'node:test';
import assert from 'node:assert/strict';
import {timeSeriesObject} from '../src/pages/time-series.js';
import {timeSeriesApi,beginSeriesView,querySeriesView,seriesView,clearSeriesView} from '../src/services/time-series-api.js';

test('invalid query and filters remove previous points without re-releaseing another series',async()=>{
  const original=timeSeriesApi.query;
  const page={points:[{timestamp:'2026-10-29T09:00:00.000001Z',value:{type:'decimal',value:'72.00'}}],nextCursor:null,state:'fresh'};
  try{
    beginSeriesView({id:'unit',timeSeries:[{name:'humidity'},{name:'temperature'}]},{id:'unit:EX-U03'});
    timeSeriesApi.query=async()=>page;
    await querySeriesView();assert.equal(seriesView().points.length,1);
    timeSeriesApi.query=async()=>{throw Object.assign(new Error(),{status:403});};
    await querySeriesView();assert.deepEqual(seriesView().points,[]);assert.equal(seriesView().data,null);
    timeSeriesApi.query=async()=>page;await querySeriesView();
    await querySeriesView({values:{property:'temperature',from:'invalid',to:'invalid'}});
    assert.deepEqual(seriesView().points,[]);assert.equal(seriesView().data,null);
  }finally{timeSeriesApi.query=original;clearSeriesView();}
});

test('period with many observations: the screen says it shows part of them and does not ask to load more',async()=>{
  const original=timeSeriesApi.query,type={id:'unit',timeSeries:[{name:'humidity'}]};let asked;
  try{
    beginSeriesView(type,{id:'unit:1'});
    timeSeriesApi.query=async(_object,_property,body)=>{asked=body;return {points:[{timestamp:'2026-10-29T09:00:00Z',value:{type:'integer',value:'7'}}],nextCursor:null,state:'fresh',sampledFrom:44639};};
    await querySeriesView();assert.equal(asked.overview,true);
    const html=timeSeriesObject(type,{__oid:'unit:1'});assert.match(html,/Showing 1 of the 44,639 observations/);assert.doesNotMatch(html,/Load more/);
  }finally{timeSeriesApi.query=original;clearSeriesView();}
});
