import test from 'node:test'
import assert from 'node:assert/strict'
import type { Binding, Version } from '../shared/model.js'
import { liveVersionRecord, unassignedBoard, versionBoardGroups, versionBoardId } from '../client/src/version-boards.js'

function version(version_code: string, title: string | null = null, changelog: string | null = null): Version {
  return { id: version_code, version_code, title, changelog, game_id: 'example', status: 'planned', planned_date: null, released_date: null }
}
function binding(platform_id: string, live_version: string | null): Binding {
  return { platform_id, platform_name: platform_id, live_version, platform_app_id: null, review_status: 'live', store_url: null }
}

test('版本看板按明确来源或渠道标记分组，233、TapTap、小红书及 B站视频与 Toy 不串', () => {
  const rows = [version('233-1.0.0', '《城墙守望》233 横屏 H5 首发'), version('V-20261207-1', 'TapTap 资料版本'),
    version('v1.0.6 · 小红书'), version('Toy v1', 'B 站 Toy 首发'), version('BV1abc', 'B站宣传视频'),
    version('1.0.0', null, '来源：微信小游戏 开发者后台。'), version('分支开发候选')]
  const groups = versionBoardGroups(rows, [])
  assert.deepEqual([...groups.keys()], ['233', 'taptap', 'xiaohongshu', 'bilibili-toy', 'bilibili-video', 'wechat', unassignedBoard])
  assert.equal(groups.get('233')?.[0].version_code, '233-1.0.0')
  assert.equal(groups.get('233')?.[0].status, 'planned')
})

test('只匹配唯一的精确线上版本，冲突归待归类，不因在线或版本号样式乱归类', () => {
  assert.equal(versionBoardId(version('1.0.0'), [binding('taptap', '1.0.0')]), 'taptap')
  assert.equal(versionBoardId(version('1.0.0'), [binding('taptap', '1.0.0'), binding('233', '1.0.0')]), unassignedBoard)
  assert.equal(versionBoardId(version('1.0.0', null, '等 TapTap 审核通过后再投 233'), [binding('233', null)]), unassignedBoard)
  assert.equal(versionBoardId(version('1.0.0 · TapTap', '小红书小工具版本'), []), unassignedBoard)
  assert.equal(versionBoardId(version('2330'), [binding('233', null)]), unassignedBoard)
  assert.equal(versionBoardGroups([], [binding('233', null)]).has('233'), false)
})

test('233 平台线上版本对齐同看板已上线的 233- 版本记录，不把在审版本显示为线上', () => {
  const reviewing: Version = { ...version('233-1.0.1'), status: 'reviewing' }
  const live: Version = { ...version('233-1.0.0'), status: 'released' }
  assert.equal(liveVersionRecord([reviewing, live], binding('233', '1.0.0')), live)
  assert.equal(liveVersionRecord([reviewing, live], binding('233', '1.0.1')), undefined)
  assert.equal(liveVersionRecord([live], binding('taptap', '1.0.0')), undefined)
})
