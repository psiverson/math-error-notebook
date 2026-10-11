import type { Model } from './types';
export function miniMaxModels(available:string[]=['MiniMax-M3'], preferred='MiniMax-M3') : Model[] {
  return available.map(model=>({model,displayName:model,isDefault:model===preferred,defaultReasoningEffort:model==='MiniMax-M3'?'thinking':'medium',supportedReasoningEfforts:model==='MiniMax-M3'
    ? [{reasoningEffort:'standard',description:'关闭思考，适合快速提取'},{reasoningEffort:'thinking',description:'开启自适应思考'}]
    : ['low','medium','high','xhigh','max'].map(reasoningEffort=>({reasoningEffort,description:'模型支持的思考等级'}))}));
}
