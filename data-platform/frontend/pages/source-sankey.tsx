const names: Record<string, string> = {
  "human.manual": "人工访问", "script.playwright": "浏览器脚本", "script.playwright_human": "拟人浏览器脚本",
  "script.selenium": "Selenium", "script.pyautogui": "PyAutoGUI", "script.http_client": "历史 HTTP 脚本", "ai.visual_gui": "视觉 Agent", "ai.browser_semantic": "语义 Agent",
  "ai.workflow_hybrid": "工作流 Agent", "ai.multi_agent": "多 Agent",
};
const taskNames: Record<string,string> = {
  compare:"任务1 · 比较商品",purchase:"任务2 · 普通购买",coupon:"任务3 · 最大优惠购买",
  recovery_network:"任务4 · 网络失败恢复",recovery_stock:"任务5 · 缺货替代购买",unspecified:"未指定任务",
};
const taskOrder=["compare","purchase","coupon","recovery_network","recovery_stock"];
const subtypeName=(name:string)=>names[name]??(name.endsWith(".other")?"其他子类型":name);

/** 三层共用比例尺；最后一层严格读取会话的子类型与任务联合分布。 */
export function SourceSankey({ labels, subtypes, subtypeTasks = {} }: {
  labels: Record<string, number>; subtypes: Record<string, number>;
  subtypeTasks?: Record<string,Record<string,number>>;
}) {
  const groups = ["human", "script", "ai"].map((key, index) => {
    const children = Object.entries(subtypes).filter(([name, count]) => name.startsWith(key + ".") && count > 0).sort((a,b) => b[1]-a[1]);
    const remainder = Math.max(0,(labels[key] ?? 0)-children.reduce((sum,child)=>sum+child[1],0));
    if (remainder) children.push([key+".other",remainder]);
    return { key, name: ["人类", "脚本", "Agent"][index], color: ["#0f9d8a", "#4676eb", "#8b5bd6"][index], children };
  }).filter(group => group.children.length);
  const count = groups.reduce((sum,g)=>sum+g.children.length,0);
  const total = groups.reduce((sum,g)=>sum+g.children.reduce((s,c)=>s+c[1],0),0);
  const allocations=new Map<string,Array<[string,number]>>();
  const taskTotals=new Map<string,number>();
  for(const group of groups)for(const [name,n] of group.children){
    const tasks=Object.entries(subtypeTasks[name]??{}).filter(([,n])=>n>0);
    const remainder=Math.max(0,n-tasks.reduce((sum,[,value])=>sum+value,0));
    // 缺少映射时明确标为未指定，不能从任务总数猜测来源分布。
    if(remainder)tasks.push(["unspecified",remainder]);
    tasks.sort(([a],[b])=>(taskOrder.includes(a)?taskOrder.indexOf(a):5)-(taskOrder.includes(b)?taskOrder.indexOf(b):5));
    allocations.set(name,tasks);
    for(const [task,value] of tasks)taskTotals.set(task,(taskTotals.get(task)??0)+value);
  }
  const taskKeys=[...taskOrder,...[...taskTotals.keys()].filter(key=>!taskOrder.includes(key))];
  const height=Math.max(340,count*42+70,taskKeys.length*54+70);
  let scale=(height-70-Math.max(0,count-groups.length)*24-Math.max(0,groups.length-1)*32)/Math.max(1,total);
  const taskArea=(unit:number)=>taskKeys.reduce((sum,key)=>sum+Math.max(34,(taskTotals.get(key)??0)*unit),0)+(taskKeys.length-1)*20;
  // 零会话任务也保留文字空间；稀疏分布时收小统一比例尺，避免节点越界。
  if(taskArea(scale)>height-84){let low=0,high=scale;for(let i=0;i<30;i++){const mid=(low+high)/2;if(taskArea(mid)<=height-84)low=mid;else high=mid;}scale=low;}
  let top=42;
  const layout=groups.map(group=>{
    const value=group.children.reduce((sum,c)=>sum+c[1],0),blockHeight=value*scale;
    const leftTop=top+(group.children.length-1)*12;
    let source=leftTop;
    const children=group.children.map(([name,n])=>{
      const h=n*scale,y=top,sy=source;top+=h+24;source+=h;
      return {name,n,h,y,sy,tasks:allocations.get(name)!};
    });
    top=top-24+32;
    return {...group,value,blockHeight,leftTop,children};
  });
  let rightTop=(height-taskArea(scale))/2;
  const tasks=taskKeys.map(key=>{
    const n=taskTotals.get(key)??0,h=n*scale,rowHeight=Math.max(34,h),y=rightTop+(rowHeight-h)/2;rightTop+=rowHeight+20;
    return {key,n,h,y};
  });
  const targets=new Map(tasks.map(task=>[task.key,task]));
  const incoming=new Map<string,number>();
  const branches=layout.flatMap(group=>group.children.flatMap(child=>{
    let outgoing=0;
    return child.tasks.map(([task,n])=>{
      const target=targets.get(task)!,h=n*scale,sy=child.y+outgoing,ty=target.y+(incoming.get(task)??0);
      outgoing+=h;incoming.set(task,(incoming.get(task)??0)+h);
      return {key:child.name+":"+task,source:child.name,task,n,h,sy,ty,color:group.color};
    });
  }));
  return <div className="ops-sankey-scroll"><svg className="ops-sankey" viewBox={`0 0 1400 ${height}`} role="img" aria-label="主体主类、执行子类型与任务类型的有效会话数量桑基图">
    <text x="154" y="17" className="sankey-column">主体主类</text><text x="658" y="17" className="sankey-column">执行子类型</text><text x="1128" y="17" className="sankey-column">任务类型</text>
    {!total && <text x="700" y="160" textAnchor="middle" className="sankey-label">暂无会话数据</text>}
    {branches.map(link=><g key={link.key} className="sankey-flow"><path d={`M 659 ${link.sy} C 845 ${link.sy}, 934 ${link.ty}, 1120 ${link.ty} L 1120 ${link.ty+link.h} C 934 ${link.ty+link.h},845 ${link.sy+link.h},659 ${link.sy+link.h} Z`} fill={link.color} fillOpacity=".2"><title>{`${subtypeName(link.source)} → ${taskNames[link.task]??link.task}：${link.n} 个会话`}</title></path></g>)}
    {layout.map(group=><g key={group.key}>
      {group.children.map(child=><g key={child.name} className="sankey-flow">
        <path d={`M 178 ${child.sy} C 390 ${child.sy}, 446 ${child.y}, 650 ${child.y} L 650 ${child.y+child.h} C 446 ${child.y+child.h},390 ${child.sy+child.h},178 ${child.sy+child.h} Z`} fill={group.color} fillOpacity=".2"><title>{`${group.name} → ${subtypeName(child.name)}：${child.n} 个会话`}</title></path>
        <rect x="650" y={child.y} width="9" height={Math.max(.5,child.h)} rx="2" fill={group.color}/>
        <text x="676" y={child.y+child.h/2-3} className="sankey-label sankey-node-text">{subtypeName(child.name)}</text>
        <text x="676" y={child.y+child.h/2+15} className="sankey-value sankey-node-text">{child.n.toLocaleString()} 会话</text>
      </g>)}
      <rect x="166" y={group.leftTop} width="12" height={group.blockHeight} rx="3" fill={group.color}/>
      <text x="146" y={group.leftTop+group.blockHeight/2-4} textAnchor="end" className="sankey-parent">{group.name}</text>
      <text x="146" y={group.leftTop+group.blockHeight/2+17} textAnchor="end" className="sankey-value">{group.value.toLocaleString()}</text>
    </g>)}
    {!!total&&tasks.map(task=><g key={task.key}>
      <rect x="1120" y={task.y} width="9" height={Math.max(.5,task.h)} rx="2" fill="#596b89" fillOpacity={task.n?1:.25}><title>{`${taskNames[task.key]??task.key}：${task.n} 个会话`}</title></rect>
      <text x="1146" y={task.y+task.h/2-3} className="sankey-label">{taskNames[task.key]??task.key}</text><text x="1146" y={task.y+task.h/2+15} className="sankey-value">{task.n.toLocaleString()} 会话</text>
    </g>)}
  </svg>{!!total&&<p className="ops-muted">悬停连线可查看每个执行子类型在各任务中的会话数。</p>}</div>;
}
