import { createIdRegistry, sanitizeComponents } from "../src/sidepanel/a2ui/sanitize";
import { MAX_CHILDREN, MAX_COMPONENTS_PER_SURFACE, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS } from "../src/sidepanel/a2ui/constants";

type Component = { id: string; component: string; [key: string]: unknown };
function normalize(input: unknown[], root = false, preferred?: string) {
  const warnings: string[] = [];
  const components = sanitizeComponents(input, warnings, root, createIdRegistry(), preferred) as Component[];
  const byId = (id: string) => components.find(c => c.id === id)!;
  return { components, warnings, byId };
}
function one(component: string, fields: Record<string, unknown> = {}) {
  return normalize([{id:"root",component,...fields}]).byId("root");
}

it("keeps generated button labels separate from explicit flat and inline component IDs", () => {
  const { byId } = normalize([
    {id:"approve",component:"Button",label:"저장"},
    {id:"btn_label_1",component:"Text",text:"안내"},
    {id:"box",component:"Row",children:[{id:"btn_label_2",component:"Text",text:"설명"}]},
  ]);
  expect(byId("btn_label_1").text).toBe("안내");
  expect(byId("btn_label_2").text).toBe("설명");
  expect(byId(String(byId("approve").child)).text).toBe("저장");
});

it("counts the implicit root in the surface budget and never creates an oversized child list", () => {
  const raw = Array.from({length: MAX_COMPONENTS_PER_SURFACE + 1}, (_, i) => ({id:"t"+i,component:"Text",text:"item"}));
  const { components, byId, warnings } = normalize(raw, true);
  const children = byId("root").children as string[];
  expect(components.length).toBeLessThanOrEqual(MAX_COMPONENTS_PER_SURFACE);
  expect(children).toHaveLength(MAX_CHILDREN);
  expect(children.every(id => !!byId(id))).toBe(true);
  expect(warnings.length).toBeGreaterThan(0);
});

it("drops invalid step counts when neither a count nor a step size is usable", () => {
  expect(one("Slider", {min:0,max:1,steps:0,step:4})).not.toHaveProperty("steps");
  expect(one("Slider", {min:0,max:1,steps:0,step:Number.MIN_VALUE})).not.toHaveProperty("steps");
});

it("keeps table dimensions bounded when guessing column names from records", () => {
  const row = Object.fromEntries(Array.from({length:MAX_TABLE_COLUMNS + 2}, (_,i) => ["k"+i, i]));
  const {byId, warnings} = normalize([{id:"t",component:"DataTable",data:Array(MAX_TABLE_ROWS + 1).fill(row)}]);
  expect(byId("t").columns).toHaveLength(MAX_TABLE_COLUMNS);
  expect(byId("t").rows).toHaveLength(MAX_TABLE_ROWS);
  expect(warnings.some(text => text.includes("열 수"))).toBe(true);
  expect(warnings.some(text => text.includes("행 수"))).toBe(true);
});

describe("form inputs supplied as literals or bindings", () => {
  it.each([
    [{min:"10",max:"40",value:"27",step:5}, {min:10,max:40,value:27,steps:6}],
    [{min:5,max:-1,value:"wrong",steps:4,label:3}, {min:5,max:105,value:5,steps:4,label:"3"}],
    [{min:1,max:3,value:{path:"/score"},step:0.5}, {min:1,max:3,value:{path:"/score"},steps:4}],
    [{min:"-",max:"",value:{literalNumber:2}}, {min:0,max:100,value:2}],
    [{}, {min:0,max:100,value:0}],
  ])("normalizes finite slider bounds and step counts for %j", (fields, expected) => {
    expect(one("Slider", fields)).toMatchObject(expected);
  });

  it.each([
    [{value:{literalBoolean:false}}, false], [{value:{call:"enabled"}}, {call:"enabled"}],
    [{checked:1},true], [{defaultChecked:"true"},true], [{checked:"false"},false],
    [{checked:0},false], [{checked:"unknown"},false],
  ])("normalizes check box values for %j", (fields, expected) => {
    expect(one("CheckBox", {text:123,...fields})).toMatchObject({label:"123",value:expected});
  });

  it("keeps usable options from a mixture of legacy choices and dynamic labels", () => {
    const choice = one("ChoicePicker", {
      label: {literalString:"항목"}, choices:["A",4,{title:"Five",value:5},{text:"Six",id:"six"},
        {label:{"@path":"/seven"}},{},null], selected:"six", variant:"multi", displayStyle:"chips", filterable:false
    });
    expect(choice).toMatchObject({
      label:"항목", options:[{label:"A",value:"A"},{label:"4",value:"4"},{label:"Five",value:"5"},
        {label:"Six",value:"six"},{label:{"@path":"/seven"},value:"opt_5"},
        {label:"옵션 6",value:"옵션 6"},{label:"옵션 7",value:"opt_7"}],
      value:["six"], variant:"multipleSelection",displayStyle:"chips",filterable:false
    });
    expect(one("ChoicePicker", {options:[{value:"one"}],variant:"single",value:{literalArray:[1,"song"]}}))
      .toMatchObject({value:["1","song"],variant:"mutuallyExclusive"});
    expect(one("ChoicePicker", {selected:{"@call":"selected"}}).value).toEqual({"@call":"selected"});
    expect(one("ChoicePicker", {filterable:1,displayStyle:"raw"})).toEqual({id:"root",component:"ChoicePicker",options:[],value:[]});
  });

  it("keeps date/time enable flags boolean and normalizes numeric and multiline fields", () => {
    expect(one("DateTimeInput", {label:"Start",enableDate:true,enableTime:"no",value:{literalString:"10:30"}}))
      .toEqual({id:"root",component:"DateTimeInput",label:"Start",value:"10:30",enableDate:true});
    expect(one("DateTimeInput", {enableTime:true})).toMatchObject({enableTime:true,value:""});
    expect(one("TextField", {placeholder:"내용",multiline:true,defaultValue:true}))
      .toMatchObject({label:"내용",variant:"longText",value:"true",placeholder:"내용"});
    expect(one("TextField", {variant:"numeric",title:"수량",text:2}))
      .toMatchObject({label:"수량",variant:"number",value:"2"});
    const {byId,warnings} = normalize([{id:"field",component:"TextField",variant:{"@path":"/v"},type:"password",usageHint:"obscured",textFieldType:"text"}]);
    expect(byId("field")).toEqual({id:"field",component:"TextField",label:"",value:"",variant:"shortText"});
    expect(warnings).toHaveLength(1);
  });

  it("preserves local actions, filters absent values, and uses safe fallbacks", () => {
    expect(one("Button",{variant:"link",title:"go",onPress:{action:" Save ",userMessage:{literalString:"저장"},
      data:{id:{literalNumber:2},confirmed:{literalBoolean:false},omitted:null}}}))
      .toMatchObject({variant:"borderless",action:{event:{name:"Save",userMessage:"저장",context:{id:2,confirmed:false}}}});
    expect(one("Button",{variant:"unexpected",child:"label",action:{event:{payload:{value:null}}}}))
      .toMatchObject({variant:"default",child:"label",action:{event:{name:"root"}}});
    expect(one("Button",{variant:"primary",action:{functionCall:{call:"formatString"}}}))
      .toMatchObject({variant:"primary",action:{functionCall:{call:"formatString"}}});
    expect(one("Button",{onClick:" next "}).action).toEqual({event:{name:"next"}});
    expect(one("Button").action).toEqual({event:{name:"root"}});
  });
});

describe("layout repair and referential integrity", () => {
  it("maps IDs in template bindings and normalizes justification without losing the chosen root", () => {
    const {byId} = normalize([
      {component:"Surface",child:"items"},
      {component:"List",id:"items",direction:"Horizontal",alignment:"middle",children:{template:{componentId:"1-item",dataBinding:"/data"}}},
      {component:"Row",id:"1-item",distribution:"space-between",alignment:"top",child:"label"},
      {component:{Text:{text:{literalString:"읽기"},variant:"body"}},id:"label"},
    ],true);
    expect(byId("root")).toMatchObject({component:"List",direction:"horizontal",align:"center",children:{componentId:"c_1_item",path:"/data"}});
    expect(byId("c_1_item")).toMatchObject({justify:"spaceBetween",align:"start",children:["label"]});
    expect(byId("label")).toMatchObject({text:"읽기",variant:"body"});
    expect(one("Column",{items:{template:{componentId:"item",path:"/all"}}}).children).toEqual({componentId:"item",path:"/all"});
    expect(one("List",{items:{componentId:"item",dataBinding:"/all"}}).children).toEqual({componentId:"item",path:"/all"});
    expect(one("List",{items:{componentId:"item"}}).children).toEqual({componentId:"item",path:"/"});
    expect(one("Column",{child:"it",justify:"center",align:"stretch"})).toMatchObject({children:["it"],justify:"center",align:"stretch"});
  });

  it("handles tab bodies and modal defaults without creating duplicate top-level nodes", () => {
    const {byId} = normalize([
      {id:"tabs",component:"Tabs",tabItems:[null,{label:"하나",content:"open-modal"},{children:["panel"]},{}]},
      {id:"open-modal",component:"Modal",trigger:"open?",content:"open!"},
      {id:"open?",component:"Icon",name:"check-circle"},
      {id:"open!",component:"Text",value:"상세"},
      {id:"panel",component:"List",child:"text"},
      {id:"text",component:"description",text:10}
    ],true);
    const tabs = byId("root").tabs as {title:string;child:string}[];
    expect(tabs.map(tab => tab.title)).toEqual(["하나","탭 3","탭 4"]);
    const modal = byId(tabs[0]!.child);
    expect(byId(String(modal.trigger))).toMatchObject({name:"check"});
    expect(byId(String(modal.content))).toMatchObject({text:"상세"});
    expect(byId(tabs[1]!.child)).toMatchObject({component:"Column",children:["panel"]});
    expect(byId(tabs[2]!.child)).toMatchObject({component:"Text",text:""});
    expect(byId("text")).toMatchObject({variant:"caption",text:"10"});
    expect(one("Tabs",{items:[]})).toEqual({id:"root",component:"Column",children:[]});
    expect(one("Modal")).toMatchObject({trigger:expect.any(String),content:expect.any(String)});
  });

  it("wraps mixed card content, including template children, and preserves plain fallbacks", () => {
    const {byId} = normalize([{id:"root",component:"Card",title:"# 안내",subtitle:"추가",body:["a",null],children:{template:{componentId:"b"}}}]);
    const children = byId(String(byId("root").child)).children as string[];
    expect(children).toHaveLength(4);
    expect(byId(children[0]!).text).toBe("# 안내");
    expect(byId(children[1]!).variant).toBe("caption");
    expect(children[2]).toBe("a");
    expect(byId(children[3]!).children).toEqual({componentId:"b",path:"/"});
    for (const fields of [{description:"대체"},{text:"대체"},{}]) {
      const card = normalize([{id:"root",component:"Card",...fields}]);
      expect(card.byId(String(card.byId("root").child)).text).toBe(Object.keys(fields).length ? "대체" : "");
    }
    const mixed = normalize([{component:"Card",id:"root",title:"목록",children:Array.from({length:120},(_,i)=>"child"+i)}]);
    expect(mixed.byId(String(mixed.byId("root").child)).children).toHaveLength(MAX_CHILDREN);
    expect(mixed.warnings.length).toBeGreaterThan(0);
  });

  it("keeps recognized icon and divider variants and strips unsupported layout properties", () => {
    expect(one("Icon",{name:{svgPath:"M0 0"}}).name).toEqual({svgPath:"M0 0"});
    expect(one("Icon",{name:{path:"/icon"}}).name).toEqual({path:"/icon"});
    for (const name of [null,{},false,"unknown"]) expect(one("Icon",{name}).name).toBe("info");
    expect(one("Divider",{direction:"Vertical"}).axis).toBe("vertical");
    expect(one("Divider",{orientation:"Horizontal"}).axis).toBe("horizontal");
    expect(one("Divider",{axis:"other",weight:"wide","@checks":[]})).toEqual({id:"root",component:"Divider"});
    for (const children of [null,{},false]) expect(one("Column",{children}).children).toEqual([]);
    expect(one("List",{children:" item ",direction:"sideways"})).toMatchObject({children:["item"]});
    expect(one("Unknown",{message:42})).toMatchObject({component:"Text",text:"42"});
    expect(one("Unknown",{items:[null,"item"]})).toMatchObject({component:"Column",children:["item"]});
  });
});

describe("compact rich results", () => {
  it("normalizes mixed table rows with explicit keys and keeps selection a local named event", () => {
    const table = one("DataTable", {
      headers:[{label:"순번",field:"n"},{header:"Visible",id:"visible"},{title:"Title"},{key:"k"}],
      data:[{n:2,Visible:false,Title:{literalString:"두 번째"},k:null},[1,true,{info:"nested"},undefined],"standalone"],
      title:10,searchable:"true",selectable:"false",actionLabel:42,onSelectAction:{event:{userMessage:{"@path":"/selection"}}},
    });
    expect(table).toMatchObject({
      title:"10",columns:["순번","Visible","Title","k"],
      rows:[[2,false,"두 번째",null],[1,true,'{"info":"nested"}',null],["standalone"]],
      searchable:true,selectable:false,actionLabel:"42",
      onSelectAction:{event:{name:"table_selection",userMessage:{"@path":"/selection"}}},
    });
    expect(one("DataTable",{rows:["first",{foo:true,bar:"ok"}]}).rows).toEqual([["first"],[true,"ok"]]);
    expect(one("DataTable")).toMatchObject({columns:[],rows:[]});
    expect(one("DataTable",{columns:[null,{},1],rows:[{}]})).toMatchObject({columns:["","","1"],rows:[[null,null,null]]});
  });

  it("keeps only safe image and tab targets, with different handling for embedded previews", () => {
    const png = "data:image/png;base64,AA==";
    expect(one("Image",{src:{literalString:png},alt:"샘플",fit:"cover",variant:"avatar"}))
      .toMatchObject({url:png,description:"샘플",fit:"cover",variant:"avatar"});
    expect(one("Image",{description:4,url:"relative",fit:"bad",variant:"bad"}))
      .toEqual({id:"root",component:"Image",description:"4",url:""});
    expect(one("TabLink",{url:png,tabId:1.2})).toEqual({component:"TabLink",id:"root",title:"탭 열기"});
    expect(one("TabLink",{url:"https://example.test/path",description:"열기",tabId:"19"}))
      .toMatchObject({title:"https://example.test/path",subtitle:"열기",tabId:19});
    expect(one("TabLink",{name:"A",tabId:{path:"/tabId"}})).toMatchObject({title:"A",tabId:{path:"/tabId"}});
    expect(one("TabLink",{tabId:0})).not.toHaveProperty("tabId");
    expect(one("ArtifactEmbed",{url:{path:"/url"},text:{}})).toEqual({id:"root",component:"ArtifactEmbed"});
    expect(one("ArtifactEmbed",{url:png,filename:"test.png",title:"미리보기",caption:"요약",mime:"image/png",kind:"image"}))
      .toMatchObject({url:png,filename:"test.png",title:"미리보기",caption:"요약",mime:"image/png",kind:"image"});
    expect(String(one("ArtifactEmbed",{text:"a".repeat(18000)}).text)).toHaveLength(16000);
  });

  it("preserves typed statistics, neutral defaults, progress bindings and localized keys", () => {
    expect(one("StatCard",{title:"수치",value:42,trend:1,description:"집계",color:"ok"}))
      .toMatchObject({label:"수치",value:"42",delta:"1",caption:"집계",tone:"success"});
    expect(one("StatCard",{subtitle:"오늘",change:{literalNumber:-2},tone:"wrong"}))
      .toEqual({id:"root",component:"StatCard",label:"",value:"",delta:"-2",caption:"오늘",tone:"neutral"});
    expect(one("Badge",{value:3,variant:"warning"})).toMatchObject({text:"3",tone:"warning"});
    expect(one("Badge",{color:""})).not.toHaveProperty("tone");
    expect(one("ProgressBar",{progress:" 45% ",max:"1,000",color:"red",subtitle:"완료"}))
      .toMatchObject({label:"진행률",value:45,max:1000,caption:"완료",tone:"danger"});
    expect(one("ProgressBar",{percent:{"@path":"/pct"},title:"측정"})).toMatchObject({label:"측정",value:{"@path":"/pct"}});
    expect(one("KeyValue",{pairs:{code:101,flag:false}}).items).toEqual([{label:"code",value:"101"},{label:"flag",value:"false"}]);
    expect(one("KeyValue",{rows:[{name:"답변",mono:true},"raw",{}]}).items)
      .toEqual([{label:"답변",value:"",mono:true},{label:"",value:"raw"},{label:"",value:""}]);
    expect(one("KeyValue",{entries:3}).items).toEqual([]);
    const {warnings,byId} = normalize([{id:"kv",component:"KeyValue",items:Array(51).fill({key:"field",value:12})}]);
    expect(warnings).toHaveLength(1);
    expect(byId("kv").items).toHaveLength(50);
  });

  it("bounds patches and summaries and maps partial steps without leaking fields from the input", () => {
    expect(one("DiffPreview",{title:"파일",path:"a.ts",additions:"4",deletions:"n/a",patch:["+ first",null,"- last"],before:{},after:[]}))
      .toEqual({id:"root",component:"DiffPreview",title:"파일",file:"a.ts",additions:4,deletions:0,patch:"+ first\n\n- last"});
    const text = "x".repeat(32000);
    const diff = one("DiffPreview",{patch:text,before:text,after:text});
    expect(diff.patch).toHaveLength(30000);
    expect(diff.before).toHaveLength(15000);
    expect(diff.after).toHaveLength(15000);
    expect(one("DiffPreview",{patch:{}})).not.toHaveProperty("patch");
    const summary = one("StepList",{title:"흐름",items:["초기",{title:"작업",status:"running",detail:text},{name:"확인",status:"custom"},null,{}]});
    expect(summary.steps).toEqual([
      {label:"초기",status:"pending"},{label:"작업",status:"running",detail:text.slice(0,300)},
      {label:"확인",status:"pending"},{label:"단계",status:"pending"},{label:"단계",status:"pending"},
    ]);
    expect(summary).not.toHaveProperty("items");
    expect(one("StepList").steps).toEqual([]);
  });
});
