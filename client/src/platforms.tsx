import { useState } from 'react'
import { Pencil, Plus } from 'lucide-react'
import { ruleOperators } from '../../shared/model'
import type { Platform, Rule } from '../../shared/model'
import { api, useData } from './api'
import type { PageProps } from './games'
import { sortTableRows, type TableSort } from './table-sort'
import { decimal, Field, fields, Header, Panel, removeEditor, Result, RowActions, Select, Table } from './ui'
import type { Editor } from './ui'

function platformEditor(platform?: Platform): Editor {
  return {
    title: platform ? '编辑平台 · ' + platform.name : '新增平台',
    save: data => api(platform ? '/platforms/' + platform.id : '/platforms', platform ? 'PATCH' : 'POST', {
      ...fields(data), enabled: Number(data.get('enabled')),
    }),
    fields: <>
      <Field label="平台名称"><input name="name" required maxLength={120} defaultValue={platform?.name} placeholder="例如 Google Play" /></Field>
      <Field label="平台标识">{platform ? <input value={platform.id} readOnly />
        : <input name="id" required maxLength={64} pattern="[a-z0-9][a-z0-9_\x2D]*" placeholder="例如 google-play" />}</Field>
      <Field label="地区"><Select name="region" options={{ CN: '国内', GLOBAL: '海外' }} defaultValue={platform?.region ?? 'CN'} /></Field>
      <Field label="结算币种"><input name="currency" required minLength={3} maxLength={3} pattern="[A-Za-z]{3}"
        defaultValue={platform?.currency ?? 'CNY'} placeholder="例如 USD" /></Field>
      <Field label="平台状态"><Select name="enabled" options={[{ value: '1', label: '启用' }, { value: '0', label: '停用' }]}
        defaultValue={String(platform?.enabled ?? 1)} /></Field>
    </>,
  }
}

function ruleEditor(platform: Platform, rule?: Rule): Editor {
  return {
    title: (rule ? '编辑考核规则' : '新增考核规则') + ' · ' + platform.name,
    save: data => api(rule ? '/kpi-rules/' + rule.id : '/platforms/' + platform.id + '/kpi-rules', rule ? 'PATCH' : 'POST', {
      ...fields(data),
      target_value: Number(data.get('target_value')),
      warning_value: data.get('warning_value') === '' ? null : Number(data.get('warning_value')),
    }),
    fields: <>
      <Field label="指标名称"><input name="metric_label" required maxLength={120} defaultValue={rule?.metric_label} placeholder="例如 分享率" /></Field>
      <Field label="指标字段"><input name="metric_key" required maxLength={120} defaultValue={rule?.metric_key} placeholder="例如 share_rate" /></Field>
      <Field label="比较方式"><Select name="operator" options={ruleOperators.map(operator => ({ value: operator, label: operator }))}
        defaultValue={rule?.operator ?? '>='} /></Field>
      <Field label="单位"><input name="unit" defaultValue={rule?.unit ?? ''} placeholder="例如 %" /></Field>
      <Field label="达标线"><input name="target_value" type="number" step="any" required defaultValue={rule?.target_value} /></Field>
      <Field label="预警线"><input name="warning_value" type="number" step="any" defaultValue={rule?.warning_value ?? ''} /></Field>
      <Field label="考核说明" wide><textarea name="description" rows={3} defaultValue={rule?.description ?? ''} /></Field>
    </>,
  }
}

function RulesTable({ platform, open }: { platform: Platform; open: PageProps['open'] }) {
  const [sort, setSort] = useState<TableSort | null>(null)
  const rules = sortTableRows(platform.kpi_rules, sort, (rule, key) => {
    if (key === 'metric_label' || key === 'target_value' || key === 'warning_value') return rule[key]
  })
  return <Table columns={[
    { label: '考核指标', sortKey: 'metric_label', firstDirection: 'ascending' },
    { label: '达标线', sortKey: 'target_value' }, { label: '预警线', sortKey: 'warning_value' }, '操作',
  ]} sort={{ current: sort, onChange: setSort }} empty={!rules.length ? '暂无考核规则' : undefined}>
    {rules.map(rule => <tr key={rule.id}>
      <td><strong>{rule.metric_label}</strong><small>{rule.metric_key}</small></td>
      <td>{rule.operator} {decimal.format(rule.target_value)}{rule.unit ?? ''}</td>
      <td>{rule.warning_value === null ? '—' : decimal.format(rule.warning_value) + (rule.unit ?? '')}</td>
      <td><RowActions name={rule.metric_label} edit={() => open(ruleEditor(platform, rule))}
        remove={() => open(removeEditor('删除考核规则', `确定删除「${platform.name}」的「${rule.metric_label}」规则？`,
          () => api('/kpi-rules/' + rule.id, 'DELETE')))} /></td>
    </tr>)}
  </Table>
}

export function PlatformsPage({ revision, open }: PageProps) {
  const result = useData<Platform[]>('/platforms', revision)
  return <>
    <Header title="平台配置" subtitle="管理发行平台、结算币种与考核达标线。"
      actions={<button className="button primary" onClick={() => open(platformEditor())}><Plus />新增平台</button>} />
    <Result result={result}>{platforms => <div className="platform-grid">
      {platforms.map(platform => <Panel key={platform.id} title={platform.name}
        action={<div className="platform-actions">
          <span className={'badge ' + (platform.enabled ? 'slate' : 'amber')}>{platform.enabled ? '启用' : '停用'} · {platform.region === 'CN' ? '国内' : '海外'} · {platform.currency}</span>
          <button className="button secondary" onClick={() => open(platformEditor(platform))}><Pencil />编辑平台</button>
          <button className="button secondary" onClick={() => open(ruleEditor(platform))}><Plus />新增规则</button>
        </div>}>
        <RulesTable platform={platform} open={open} />
      </Panel>)}
    </div>}</Result>
  </>
}
