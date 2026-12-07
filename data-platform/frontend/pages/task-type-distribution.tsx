import { scenarioName } from "./task-review";
const tasks=["compare","purchase","coupon","recovery_network","recovery_stock"];
const sources=[{id:"human",name:"人类"},{id:"script",name:"脚本"},{id:"ai",name:"Agent"}] as const;

/** 保留任务数量的条长，内部比例只使用该任务的三类访问者数量。 */
export function TaskTypeDistribution({taskTypes,subtypeTasks}: {
  taskTypes:Record<string,number>;subtypeTasks:Record<string,Record<string,number>>;
}) {
  const maximum=Math.max(1,...Object.values(taskTypes));
  return <article className="ops-card ops-task-distribution">
    <div className="ops-card-head"><div><p className="ops-kicker">任务覆盖</p><h2>任务类型分布</h2></div><span className="ops-count-chip">5 类任务</span></div>
    <div className="ops-chart-legend ops-task-legend">{sources.map(source=><span key={source.id} className={source.id}>{source.name}</span>)}</div>
    <div className="ops-task-rows">{tasks.map((task,index)=>{
      const count=taskTypes[task]??0;
      const parts=sources.map(source=>{
        // 合并同一主类的所有执行子类型；不把全局来源比例套到每项任务。
        const value=Object.entries(subtypeTasks??{}).filter(([subtype])=>subtype.startsWith(source.id+".")).reduce((sum,[,counts])=>sum+(counts[task]??0),0);
        return {...source,value,percent:count?100*value/count:0};
      });
      const description=parts.map(part=>`${part.name} ${part.value}个（${part.percent.toFixed(1)}%）`).join("，");
      return <div key={task} data-task={task}><span className="ops-task-index">{String(index+1).padStart(2,"0")}</span><span>{scenarioName(task)}</span><strong>{count.toLocaleString()}</strong>
        <div className="ops-task-track" role="img" aria-label={`${scenarioName(task)}：共${count}个会话，${description}`}>
          <div className="ops-task-stack" style={{width:`${100*count/maximum}%`}}>{parts.filter(part=>part.value>0).map(part=><span key={part.id} className={`ops-task-segment is-${part.id}`} data-source={part.id} data-count={part.value} data-percent={part.percent.toFixed(1)} style={{width:`${part.percent}%`}} title={`${part.name}：${part.value}个会话（${part.percent.toFixed(1)}%）`}>
            {part.percent>=10?`${Math.round(part.percent)}%`:null}
          </span>)}</div>
        </div>
      </div>;
    })}</div>
  </article>;
}
