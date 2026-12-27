// DAT-11: texts of Vertex (T.vx) and of the operational Map (T.mp). Extends the shared text table; import T from here (not from foundry-strings.js) in the new modules,
// so the extension is always loaded before the first render.
import {phrase} from './i18n.js';
import {T} from './foundry-strings.js';

T.mp={
 title:phrase('Map'),sub:phrase('Warehouses, customers, suppliers and deliveries of Lumina Distribution on a map you can pan, zoom, measure and draw on.'),
 mapLabel:n=>phrase`Operational map with ${n} pins`,country:'BRAZIL',baseMap:phrase('Base map: vector contours drawn for Datacube.'),
 types:{warehouse:phrase('Warehouse'),customer:phrase('Customer'),supplier:phrase('Supplier'),delivery:phrase('Delivery')},
 m:{capacity:phrase('Capacity'),pallets:'pallets',util:phrase('Utilization'),waiting:phrase('Deliveries waiting'),manager:phrase('Manager'),openOrders:phrase('Open orders'),lateOrders:phrase('Late orders'),orderValue:phrase('Order value'),credit:phrase('Credit limit'),
  onTime:phrase('On-time rate'),rating:phrase('Rating'),category:phrase('Category'),order:phrase('Order'),status:phrase('Status'),departed:phrase('Departed'),distance:phrase('Distance')},
 toolsLabel:phrase('Map tools'),tSelect:phrase('Select'),tSelectTip:phrase('Click a pin to select it; Shift-click adds to the selection'),tArea:phrase('Select area'),tAreaTip:phrase('Drag a rectangle to select every pin inside'),
 tAround:phrase('Search around'),tAroundTip:phrase('Add the objects linked to the selected pins'),tDraw:phrase('Draw'),tDrawTip:phrase('Draw points, lines and polygons on the map'),tMeasure:phrase('Measure'),tMeasureTip:phrase('Measure distance, area and perimeter'),
 tDelete:phrase('Delete'),tDeleteTip:phrase('Delete the selected drawing'),drawKind:phrase('Shape to draw'),kinds:{point:phrase('Point'),line:phrase('Line'),polygon:phrase('Polygon')},
 selected:n=>phrase`${n} selected`,clear:phrase('Clear'),makeRoute:phrase('Create route'),makeRouteN:n=>n>=2?phrase`Create route from ${n} pins`:phrase('Select 2 or more pins to create a route'),
 hintSelect:phrase('Drag to pan, scroll to zoom. Click a pin to see its card; Shift-click to select several.'),hintArea:phrase('Drag a rectangle on the map to select every pin inside it.'),
 hintDraw:{point:phrase('Click the map to drop a point.'),line:phrase('Click to add points. Double-click or Finish to end the line.'),polygon:phrase('Click to add corners. Double-click or Finish to close the polygon.')},
 hintMeasure:phrase('Click the map to add points. Double-click to close a shape and get area and perimeter.'),points:n=>n===1?phrase('1 point'):phrase`${n} points`,
 finish:phrase('Finish'),cancel:phrase('Cancel'),reset:phrase('Reset'),closeShape:phrase('Close shape'),openShape:phrase('Open shape'),
 scaleLabel:phrase('Map scale'),compass:phrase('North is up. Click to fit the map to the screen.'),cardLabel:n=>phrase`Details of ${n}`,closeCard:phrase('Close card'),openObject:phrase('Open object'),openVertex:phrase('Open in Vertex'),
 zoomLabel:phrase('Zoom'),zoomIn:phrase('Zoom in'),zoomOut:phrase('Zoom out'),fit:phrase('Fit to screen'),zoomSel:phrase('Zoom to selection'),openFull:phrase('Open full map'),
 timeline:phrase('Timeline'),play:phrase('Play'),pause:phrase('Pause'),stepBack:phrase('Previous day'),stepNext:phrase('Next day'),now:'today',departures:(n,d)=>phrase`${n} departure${n===1?'':'s'} on ${d}`,
 timeSummary:(a,b,c)=>phrase`${a} in transit · ${b} delivered · ${c} waiting`,
 legend:phrase('Legend and search'),tabs:{legend:phrase('Legend'),find:phrase('Find')},findPh:phrase('Search pins by name, city or status'),findNone:phrase('No pins found'),findHint:phrase('Type a name, a city or a status.'),
 layers:phrase('Layers'),layer:{warehouse:phrase('Warehouses'),customer:phrase('Customers'),supplier:phrase('Suppliers'),delivery:phrase('Deliveries'),routes:phrase('Routes'),shapes:phrase('Drawings'),labels:phrase('City labels')},
 follow:phrase('Follow moving deliveries'),colorBy:phrase('Color pins by'),colorOpt:{type:'Object type',region:phrase('Region'),status:phrase('Status')},noPins:phrase('No pins on the map'),
 detailsLabel:phrase('Entity details'),dtabs:{details:phrase('Entity 360'),measure:phrase('Measure'),routes:phrase('Routes'),shapes:phrase('Drawings')},pickPin:phrase('Select a pin on the map to see its Entity 360: metrics, properties, linked objects and recent activity.'),
 deselect:n=>phrase`Remove ${n} from the selection`,properties:phrase('Properties'),linked:phrase('Linked objects'),noLinked:phrase('No linked objects on the map.'),activity:phrase('Recent activity'),noActivity:phrase('No recent changes.'),center:phrase('Center on map'),
 measureEmpty:phrase('Choose the Measure tool and click the map to add points.'),distance:phrase('Distance'),pointsLabel:phrase('Points'),area:phrase('Area'),perimeter:phrase('Perimeter'),segments:phrase('Segments'),saveDrawing:phrase('Save as drawing'),
 routesText:phrase('Select two or more pins and create a route: the stops are ordered from the nearest warehouse.'),noRoutes:phrase('No routes yet.'),routeInfo:(s,km,h)=>phrase`${s} stops · ${km} · about ${h} h`,deleteRoute:n=>phrase`Delete route ${n}`,
 noShapes:phrase('No drawings yet. Use Draw or Measure and save the result.'),selectInside:n=>phrase`Select pins inside ${n}`,deleteShape:n=>phrase`Delete ${n||phrase('drawing')}`,
 shapeName:(k,n)=>`${T.mp.kinds[k]} ${n}`,shapeSaved:k=>phrase`${k} saved`,shapeDeleted:n=>n?phrase`Deleted ${n}`:phrase('Drawing deleted'),noLinkedToast:phrase('No linked objects found for the selection.'),
 aroundToast:n=>phrase`Search around added ${n} linked pin${n===1?'':'s'}`,routeName:(n,a,b)=>phrase`Route ${n}: ${a} to ${b}`,routeSaved:n=>phrase`Route with ${n} stops saved`,routeDeleted:phrase('Route deleted'),
 noneInside:phrase('No pins inside this shape.'),insideToast:n=>phrase`${n} pin${n===1?'':'s'} selected inside the shape`,areaToast:n=>phrase`${n} pin${n===1?'':'s'} selected`,areaNone:phrase('No pins in that area.'),
 noLocation:n=>phrase`${n} objects have no location on the map.`,cfgOut:'Writes the selected pin to',cfgAlsoSel:'Also update "Selected object" (other widgets follow)',openMapBtn:phrase('Open in Map')
};

T.vx={
 title:phrase('Vertex'),sub:phrase('Start with one object and follow its connections: Search Around, grouped nodes, timeline, scenarios and the order-to-delivery process.'),
 tabGraph:phrase('Object graph'),tabProcess:phrase('Process'),saveGraph:phrase('Save graph'),clearGraph:phrase('Clear graph'),graphLabel:'Vertex object graph',legendTitle:phrase('Object types'),countsLabel:phrase('Objects by type'),
 objType:phrase('Object type'),object:phrase('Object'),start:phrase('Start graph'),add:phrase('Add'),startTitle:phrase('Start with an object'),startText:'Pick one object. Search Around then adds its linked objects, and many objects of the same type collapse into one grouped node.',
 suggested:phrase('Good places to start'),sugOrder:d=>phrase`Order ${d} days late`,sugSupplier:'Supplier with the most delays',sugWarehouse:'Warehouse above 92% of capacity',sugCustomer:'Customer with late orders',
 savedTitle:phrase('Saved graphs'),savedNone:phrase('No saved graphs yet. Build a graph and use Save graph.'),nodesN:n=>phrase`${n} object${n===1?'':'s'}`,deleteGraph:n=>phrase`Delete graph ${n}`,graphDeleted:'Graph deleted',
 addObject:'Add object',panelEmpty:phrase('Select a node to see its details and to search around it.'),around:phrase('Search around'),aroundAll:'Search around all',aroundSel:phrase('Search around'),aroundSelTip:'Add the objects linked to the selected node',
 addLinked:n=>phrase`Add ${n} linked`,allShown:'Everything linked is already in the graph',group:phrase('Group'),noLinks:phrase('This type has no links.'),expandAll:'Expand groups',
 groupText:(n,pl,owner)=>phrase`${n} ${pl} linked to ${owner} are grouped in one node. Add them one by one or expand the whole group.`,andMore:n=>`and ${n} more`,expandGroup:'Expand group',removeGroup:phrase('Remove group'),
 simulateThis:'Simulate a delay',openObject:phrase('Open object'),openMap:phrase('Open in Map'),removeNode:phrase('Remove from graph'),scenarioOn:(d,n)=>phrase`Scenario on: ${n} delayed by ${d} days.`,
 nothingNew:'Nothing new to add: everything linked is already in the graph.',reached:n=>phrase`Search around reached ${n} object${n===1?'':'s'}`,pickFirst:'Pick an object first.',added:n=>phrase`${n} added to the graph`,
 expanded:n=>phrase`${n} object${n===1?'':'s'} expanded`,removed:phrase('Removed from the graph'),saveTitle:phrase('Save graph'),saveName:phrase('Name'),saveDefault:n=>n?phrase`Graph from ${n}`:phrase('My graph'),savedToast:n=>phrase`Graph "${n}" saved`,
 timeline:phrase('Timeline'),play:phrase('Play'),pause:phrase('Pause'),timelineText:'Dates of the objects in the graph. Move the slider to see the graph as of a day: objects that have not happened yet fade.',
 timelineAlt:n=>phrase`Timeline with ${n} events`,asOf:'As of',noEvents:'No events up to this day.',series:phrase('Time series'),pickNode:'Select a node to see its time series.',
 firstEvent:d=>phrase`First event on ${d}.`,seriesAlt:(t,a,b)=>phrase`${t}: from ${a} to ${b}`,
 ev:{placed:'Order placed',promised:phrase('Promised date'),departed:phrase('Departed')},
 seriesT:{order:phrase('Days late, last two weeks'),supplier:phrase('On-time rate by week'),warehouse:'Utilization by day',customer:phrase('Monthly order value'),delivery:'Distance traveled by day',generic:'Simulated signal'},
 scenario:'Scenario simulation',scText:'Delay a supplier and see the effect spread over its orders, their deliveries and the customers waiting.',scSupplier:phrase('Supplier'),scDelay:'Delay',daysN:n=>phrase`${n} day${n===1?'':'s'}`,
 scRun:'Simulate',scRerun:'Simulate again',scAdd:'Add impacted objects to graph',scReset:'Reset scenario',scBadge:(n,d)=>`${n} +${d} days`,
 kOrders:'Orders affected',kNewLate:'Newly late',kDeliveries:phrase('Deliveries'),kCustomers:phrase('Customers'),kValue:'Value at risk',kMax:'Worst delay',
 scCols:[phrase('Order'),phrase('Customer'),phrase('Value'),phrase('Days late'),phrase('Impact')],scNone:'This supplier has no open orders: nothing to propagate.',sev:{ok:'No impact',warn:'At risk',bad:'Critical'},impactAdded:n=>phrase`${n} impacted objects added to the graph`,
 proc:{title:phrase('Order-to-delivery process'),lanesLegend:'Lanes',cases:'cases',avgTime:'avg time',reschedule:phrase('Reschedule'),lanes:{customer:phrase('Customer'),sales:phrase('Sales'),warehouse:phrase('Warehouse'),logistics:phrase('Logistics')},
  panelEmpty:'Select a step to see its cases, time and variants. Labels on the arrows show the average time; badges show the late share.',reschedText:'Orders that miss the promised date go back through a reschedule before delivery.',
  ofCases:'of the cases take this path',late:phrase('Late share'),variants:phrase('Variants'),openMining:'Open Process Mining',varCols:[phrase('Path'),phrase('Share'),phrase('Cases'),phrase('Avg days'),phrase('Late')],}
};
export{T};
