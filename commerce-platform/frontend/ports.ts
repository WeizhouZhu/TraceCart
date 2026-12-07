/** 商城只组合正常任务导航，不包含采集器或采集通信。 */
export interface CommerceBrowserPorts { hasHumanTask(): Promise<boolean> }
let configuredPorts: CommerceBrowserPorts | undefined;
export function configureCommerceBrowserPorts(ports: CommerceBrowserPorts) { configuredPorts = ports; }
export function hasHumanTask() {
  if (!configuredPorts) throw new Error("商城浏览器端口尚未配置");
  return configuredPorts.hasHumanTask();
}
