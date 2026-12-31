--[[
  yanzubox 影院增强脚本（参考 YaoPlayer / mpv-Yaozhi 的播放体验设计）
  - 起播格式徽章：分辨率、HDR/SDR、视频编码/帧率/硬解、音频格式卡片，自动淡入淡出
  - 常驻画质信息徽标栏：底部信息胶囊（硬解、4K、HDR、编码、码率、网速、缓存），贴合 uosc 边距
  - 中文右键菜单：通过 uosc 的 open-menu 接口弹出圆角深色中文功能菜单
  - 剧集请求桥：上一集/下一集写入 user-data/yanzu/request，由主进程 IPC 观察并转发给剧集队列
]]

local assdraw = require('mp.assdraw')
local utils = require('mp.utils')
local msg = require('mp.msg')

local badge_ov = mp.create_osd_overlay('ass-events')
local info_ov = mp.create_osd_overlay('ass-events')

local FONT_CN = 'Microsoft YaHei'

local function get_ud(path, fallback)
	local v = mp.get_property_native(path)
	if v == nil then return fallback end
	return v
end

local function set_ud(path, value)
	mp.set_property_native(path, value)
end

local intro_end_sec = 0
local outro_start_sec = 0

local function fmt_clock(sec)
	sec = math.max(0, math.floor(tonumber(sec) or 0))
	local h = math.floor(sec / 3600)
	local m = math.floor((sec % 3600) / 60)
	local s = sec % 60
	if h > 0 then return string.format('%d:%02d:%02d', h, m, s) end
	return string.format('%02d:%02d', m, s)
end

local function push_yanzu_request(payload)
	mp.set_property('user-data/yanzu/request', utils.format_json(payload))
end

local function mark_intro_point()
	local pos = tonumber(mp.get_property('time-pos'))
	if not pos or pos < 1 then
		mp.osd_message('尚未开始播放，暂时无法记录片头时间', 2)
		return
	end
	push_yanzu_request({ action = 'set-intro', seconds = pos, ts = os.clock() })
	mp.osd_message(string.format('已把片头结束点记为 %s\n后续每一集将自动从该时间开始播放', fmt_clock(pos)), 3)
end

local function mark_outro_point()
	local pos = tonumber(mp.get_property('time-pos'))
	if not pos or pos < 1 then
		mp.osd_message('尚未开始播放，暂时无法记录片尾时间', 2)
		return
	end
	push_yanzu_request({ action = 'set-outro', seconds = pos, ts = os.clock() })
	mp.osd_message(string.format('已把片尾开始点记为 %s\n播到该时间将自动播放下一集', fmt_clock(pos)), 3)
end

local function clear_intro_outro_points()
	push_yanzu_request({ action = 'clear-intro-outro', ts = os.clock() })
	mp.osd_message('已清除本剧的片头/片尾跳过设置', 2.5)
end

-- RGB (#rrggbb 或 rrggbb) -> ASS BGR 十六进制（不带 &H）
local function bgr(hex)
	hex = tostring(hex or ''):gsub('#', ''):lower()
	if #hex ~= 6 then return 'ffffff' end
	return hex:sub(5, 6) .. hex:sub(3, 4) .. hex:sub(1, 2)
end

local function alpha_hex(opacity)
	opacity = math.max(0, math.min(1, opacity == nil and 1 or opacity))
	return string.format('%02X', math.floor((1 - opacity) * 255 + 0.5))
end

local function ass_escape(s)
	return tostring(s or ''):gsub('\\', '\\\\'):gsub('{', '\\{'):gsub('}', '\\}'):gsub('\n', '\\N')
end

-- UTF-8 字符近似像素宽度（CJK 按全宽，大写/数字略宽）
local function text_width(s, size)
	local w = 0
	local str = tostring(s or '')
	local i = 1
	while i <= #str do
		local b = str:byte(i)
		local cp, len = b, 1
		if b >= 240 then len, cp = 4, b % 16
		elseif b >= 224 then len, cp = 3, b % 32
		elseif b >= 192 then len, cp = 2, b % 64 end
		for k = 1, len - 1 do
			local nb = str:byte(i + k)
			if not nb then break end
			cp = cp * 64 + (nb % 64)
		end
		if cp >= 0x2E80 then w = w + size * 1.0
		elseif (cp >= 0x41 and cp <= 0x5A) or (cp >= 0x30 and cp <= 0x39) then w = w + size * 0.62
		else w = w + size * 0.54 end
		i = i + len
	end
	return w
end

local function new_canvas(fade)
	return { ass = assdraw.ass_new(), fade = fade }
end

function new_canvas_rect(canvas, x0, y0, x1, y1, r, color, opacity, border_w, border_color, border_opacity)
	local ass = canvas.ass
	ass:new_event()
	ass:pos(0, 0)
	local tags = string.format('{\\rDefault\\an7\\blur0\\bord%.2f\\shad0\\1c&H%s&\\1a&H%s&',
		border_w or 0, bgr(color), alpha_hex(opacity))
	if (border_w or 0) > 0 then
		tags = tags .. string.format('\\3c&H%s&\\3a&H%s&', bgr(border_color or color), alpha_hex(border_opacity or opacity))
	end
	ass.text = ass.text .. tags .. (canvas.fade or '') .. '}'
	ass:draw_start()
	if r and r > 0 then ass:round_rect_cw(x0, y0, x1, y1, r) else ass:rect_cw(x0, y0, x1, y1) end
	ass:draw_stop()
end

function new_canvas_text(canvas, x, y, align, size, text, color, opacity, bold)
	local ass = canvas.ass
	ass:new_event()
	local tags = string.format('{\\an%d\\pos(%.1f,%.1f)\\rDefault\\fn%s\\fs%.1f\\bord0\\shad0\\1c&H%s&\\1a&H%s&',
		align or 5, x, y, FONT_CN, size, bgr(color or '#ffffff'), alpha_hex(opacity))
	if bold then tags = tags .. '\\b1' end
	ass.text = ass.text .. tags .. (canvas.fade or '') .. '}' .. ass_escape(text)
end

local function flush_canvas(canvas, ov, z)
	local ow = mp.get_property_native('osd-width') or 1280
	local oh = mp.get_property_native('osd-height') or 720
	if not ow or not oh or ow <= 0 or oh <= 0 then return end
	ov.res_x = ow
	ov.res_y = oh
	ov.data = canvas.ass.text
	ov.z = z
	ov:update()
end

local function clear_overlay(ov)
	ov.data = ''
	ov:update()
end

-- ---------------------------------------------------------------- 媒体信息计算

local track_list = {}

local function current_video_track()
	for _, t in ipairs(track_list) do
		if t.type == 'video' and t.selected then return t end
	end
	for _, t in ipairs(track_list) do
		if t.type == 'video' and not t.albumart then return t end
	end
	return nil
end

local function current_audio_track()
	for _, t in ipairs(track_list) do
		if t.type == 'audio' and t.selected then return t end
	end
	return nil
end

local function video_codec_name()
	local vt = current_video_track()
	local c = tostring((vt and vt.codec) or mp.get_property('video-format') or ''):lower():gsub('[^a-z0-9]', '')
	if c:find('hevc') or c:find('h265') then return 'HEVC' end
	if c:find('h264') or c == 'avc1' then return 'H.264' end
	if c:find('av1') then return 'AV1' end
	if c:find('vp9') then return 'VP9' end
	if c:find('vp8') then return 'VP8' end
	if c ~= '' then return c:upper():sub(1, 8) end
	return ''
end

local function is_hwdec()
	local h = tostring(mp.get_property('hwdec-current') or ''):lower()
	return h ~= '' and h ~= 'no' and h ~= 'nil'
end

local function dynamic_range_label(vp)
	vp = vp or mp.get_property_native('video-params') or {}
	local gamma = tostring(vp.gamma or '')
	local prim = tostring(vp.primaries or '')
	if gamma == 'pq' or (prim == 'bt.2020' and gamma == 'smpte2084') then
		local vt = current_video_track()
		local title = tostring((vt and vt.title) or ''):lower()
		if title:find('dovi') or title:find('dolby vision') then return 'Dolby Vision' end
		return 'HDR10'
	elseif gamma == 'hlg' then
		return 'HLG'
	end
	return 'SDR'
end

local function resolution_tier(w, h)
	local short_side = math.min(w or 0, h or 0)
	local long_side = math.max(w or 0, h or 0)
	if short_side >= 2100 or long_side >= 3800 then return '4K UHD' end
	if short_side >= 1400 or long_side >= 2500 then return '2K QHD' end
	if short_side >= 1000 or long_side >= 1800 then return '1080P' end
	if short_side >= 680 or long_side >= 1200 then return '720P' end
	if short_side > 0 then return tostring(short_side) .. 'P' end
	return ''
end

local function fps_value(vp)
	vp = vp or {}
	return tonumber(vp.fps) or tonumber(mp.get_property('container-fps')) or 0
end

local function channel_label()
	local at = current_audio_track()
	local raw_ch = tostring((at and (at['audio-channels'] or at.demux_channel_count or at['demux-channel-count'])) or '')
	local demux_ch = tostring((at and at['demux-channels']) or '')
	if demux_ch == 'stereo' then return '2.0' end
	if demux_ch == 'mono' then return '1.0' end
	if demux_ch:find('%.') then return (demux_ch:gsub('%s*%b()', '')) end
	local cp = mp.get_property_native('audio-params') or {}
	local count = tonumber(raw_ch) or tonumber(cp['channel-count']) or tonumber(cp.channel_count)
	if count == 1 then return '1.0' end
	if count == 2 then return '2.0' end
	if count == 6 then return '5.1' end
	if count == 8 then return '7.1' end
	if raw_ch ~= '' then return raw_ch end
	return ''
end

local function audio_format_label()
	local at = current_audio_track()
	local c = tostring((at and at.codec) or ''):lower():gsub('[^a-z0-9]', '')
	local desc = (tostring((at and at['codec-desc']) or '') .. ' ' .. tostring((at and at.title) or '')):lower()
	local ch = channel_label()
	local name = ''
	if desc:find('atmos') then name = 'Dolby Atmos'
	elseif c == 'eac3' then name = 'DD+'
	elseif c == 'ac3' then name = 'Dolby'
	elseif c == 'truehd' or c == 'mlp' then name = 'TrueHD'
	elseif c:find('dts') or c == 'dca' then name = 'DTS'
	elseif c == 'aac' then name = 'AAC'
	elseif c == 'flac' then name = 'FLAC'
	elseif c == 'opus' then name = 'Opus'
	elseif c == 'mp3' then name = 'MP3'
	elseif c ~= '' then name = c:upper():sub(1, 7)
	else return '' end
	if ch ~= '' and name ~= 'Dolby Atmos' then return name .. ' ' .. ch end
	return name
end

-- ---------------------------------------------------------------- 起播格式徽章
local render_info_bar

local badge_state = {
	showing = false,
	start_time = 0,
	hold_seconds = 4.6,
	fade_in = 0.28,
	fade_out = 0.75,
	cards = {},
}

local function build_badge_cards()
	local vp = mp.get_property_native('video-params') or {}
	local w = tonumber(vp.w or vp.width) or 0
	local h = tonumber(vp.h or vp.height) or 0
	local fps = fps_value(vp)
	local dr = dynamic_range_label(vp)
	local codec = video_codec_name()
	local af = audio_format_label()
	local cards = {}

	if w > 0 and h > 0 then
		cards[#cards + 1] = {
			title = resolution_tier(w, h),
			sub = string.format('%d×%d', w, h),
			color = '#38bdf8',
			sub_color = '#bfe9ff',
		}
	end
	cards[#cards + 1] = {
		title = dr,
		sub = tostring(vp.primaries or (dr == 'SDR' and 'bt.709' or 'bt.2020')),
		color = dr == 'SDR' and '#7dd3fc' or '#fbbf24',
		sub_color = '#e5e7eb',
	}
	if codec ~= '' then
		local fps_txt = fps >= 10 and (string.format('%.2f', fps):gsub('%.00$', '')) .. ' FPS' or ''
		cards[#cards + 1] = {
			title = codec,
			sub = (is_hwdec() and '硬解' or '软解') .. (fps_txt ~= '' and (' · ' .. fps_txt) or ''),
			color = '#c084fc',
			sub_color = is_hwdec() and '#86efac' or '#e5e7eb',
		}
	end
	if af ~= '' then
		cards[#cards + 1] = {
			title = af,
			sub = '音轨格式',
			color = '#34d399',
			sub_color = '#bbf7d0',
		}
	end
	return cards
end

local badge_clear_timer = nil
local badge_anim_timer = nil
local badge_tick_t = 0

local function clear_badges()
	badge_state.showing = false
	if badge_clear_timer then badge_clear_timer:kill(); badge_clear_timer = nil end
	if badge_anim_timer then badge_anim_timer:kill(); badge_anim_timer = nil end
	clear_overlay(badge_ov)
	render_info_bar()
end

local function render_badges(alpha)
	alpha = math.max(0, math.min(1, alpha == nil and 1 or alpha))
	local canvas = new_canvas()
	local ow = mp.get_property_native('osd-width') or 1280
	local oh = mp.get_property_native('osd-height') or 720
	local s = math.max(1.0, math.min(1.6, oh / 720))
	local card_h = 62 * s
	local gap = 14 * s
	local widths = {}
	local total_w = 0
	for i, c in ipairs(badge_state.cards) do
		local w = math.max(132 * s, text_width(c.title, 21 * s) + 44 * s, text_width(c.sub, 12 * s) + 28 * s)
		widths[i] = w
		total_w = total_w + w + (i > 1 and gap or 0)
	end

	local x = (ow - total_w) / 2
	local y_top = math.max(68 * s, oh * 0.105)
	local y_bot = y_top + card_h
	new_canvas_rect(canvas, x - 14 * s, y_top - 10 * s, x + total_w + 14 * s, y_bot + 10 * s, 16 * s, '#060a12', 0.45 * alpha, 0, '#060a12', 0)
	for i, c in ipairs(badge_state.cards) do
		local cw = widths[i]
		new_canvas_rect(canvas, x, y_top, x + cw, y_bot, 10 * s, '#101724', 0.88 * alpha, 1.8 * s, c.color, 0.95 * alpha)
		new_canvas_rect(canvas, x + 14 * s, y_top + 1.5 * s, x + cw - 14 * s, y_top + 3.5 * s, 1 * s, c.color, 0.85 * alpha)
		new_canvas_text(canvas, x + cw / 2, y_top + card_h * 0.41, 5, 21 * s, c.title, '#ffffff', alpha, true)
		new_canvas_text(canvas, x + cw / 2, y_top + card_h * 0.79, 5, 11.5 * s, c.sub, c.sub_color or '#cbd5e1', 0.95 * alpha, false)
		x = x + cw + gap
	end
	flush_canvas(canvas, badge_ov, 2200)
end

local function start_badge_animation()
	if badge_anim_timer then badge_anim_timer:kill(); badge_anim_timer = nil end
	badge_tick_t = 0
	badge_anim_timer = mp.add_periodic_timer(1 / 20, function()
		badge_tick_t = badge_tick_t + 0.05
		local a = 1
		if badge_tick_t < badge_state.fade_in then
			a = badge_tick_t / badge_state.fade_in
		elseif badge_tick_t > (badge_state.hold_seconds - badge_state.fade_out) then
			a = math.max(0, (badge_state.hold_seconds - badge_tick_t) / badge_state.fade_out)
		end
		if badge_tick_t >= badge_state.hold_seconds then
			clear_badges()
		else
			render_badges(a)
		end
	end)
end

local function show_startup_badges(manual)
	if mp.get_property_bool('idle-active') then
		if manual then mp.osd_message('当前没有正在播放的视频', 2) end
		return
	end
	local vp = mp.get_property_native('video-params')
	if (not vp or not (vp.w or vp.width)) and not manual then return end
	if get_ud('user-data/yanzu/badges-enabled', true) == false and not manual then return end
	badge_state.cards = build_badge_cards()
	badge_state.showing = true
	render_badges(1)
	start_badge_animation()
	render_info_bar()
end

-- ---------------------------------------------------------------- 常驻画质与网络信息栏

local function fmt_bitrate(bps)
	bps = tonumber(bps) or 0
	if bps <= 0 then return '' end
	if bps >= 1000000 then return string.format('%.1f', bps / 1000000):gsub('%.0$', '') .. ' Mbps' end
	return string.format('%.0f Kbps', bps / 1000)
end

local function fmt_speed(bytes)
	bytes = tonumber(bytes) or 0
	if bytes <= 0 then return '' end
	if bytes >= 1048576 then return string.format('%.1f MB/s', bytes / 1048576) end
	return string.format('%.0f KB/s', bytes / 1024)
end

render_info_bar = function()
	-- 跟随 uosc 播放控件显隐：控件隐藏（鼠标静止自动隐藏 / 菜单覆盖）时同步隐藏徽标栏
	local ctrl_vis = tonumber(get_ud('user-data/yanzu/controls-visible', 1))
	local controls_hidden = ctrl_vis ~= nil and ctrl_vis <= 0.05
	if badge_state.showing or controls_hidden or get_ud('user-data/yanzu/info-enabled', true) == false or mp.get_property_bool('idle-active') then
		clear_overlay(info_ov)
		return
	end
	local vp = mp.get_property_native('video-params') or {}
	local w = tonumber(vp.w or vp.width) or 0
	local h = tonumber(vp.h or vp.height) or 0
	if w == 0 then
		clear_overlay(info_ov)
		return
	end

	local tags = {}
	tags[#tags + 1] = { text = is_hwdec() and '硬解' or '软解', color = is_hwdec() and '#86efac' or '#fcd34d' }
	tags[#tags + 1] = { text = resolution_tier(w, h), color = '#ffffff', strong = true }
	local dr = dynamic_range_label(vp)
	if dr ~= 'SDR' then tags[#tags + 1] = { text = dr, color = '#fcd34d' } end
	local codec = video_codec_name()
	local fps = fps_value(vp)
	if codec ~= '' then
		tags[#tags + 1] = { text = fps >= 10 and (codec .. ' ' .. math.floor(fps + 0.5) .. 'FPS') or codec, color = '#e2e8f0' }
	end
	local af = audio_format_label()
	if af ~= '' then tags[#tags + 1] = { text = af, color = '#cbd5e1' } end
	local vb = fmt_bitrate(mp.get_property_native('video-bitrate'))
	if vb ~= '' then tags[#tags + 1] = { text = '码率 ' .. vb, color = '#e2e8f0' } end
	local ns = fmt_speed(mp.get_property_native('cache-speed'))
	if ns ~= '' then tags[#tags + 1] = { text = '网络 ' .. ns, color = '#93c5fd' } end
	local cd = tonumber(mp.get_property_native('demuxer-cache-duration')) or 0
	if mp.get_property_bool('demuxer-via-network') and cd > 1 then
		tags[#tags + 1] = { text = string.format('缓存 %ds', math.floor(cd)), color = '#94a3b8' }
	end

	local ow = mp.get_property_native('osd-width') or 1280
	local oh = mp.get_property_native('osd-height') or 720
	local s = math.max(1.05, math.min(1.7, oh / 720))
	local pill_h = 25 * s
	local gap = 7 * s
	local x = 14 * s
	-- 放在左上 uosc 顶栏下方，彻底避开底部按钮与字幕，起播徽章显示期间自动隐藏
	local y_top = 62 * s
	local y_bot = y_top + pill_h

	local canvas = new_canvas()
	for _, t in ipairs(tags) do
		local tw = text_width(t.text, 12 * s) + 20 * s
		new_canvas_rect(canvas, x, y_top, x + tw, y_bot, 6 * s, '#0b111b', 0.78, 1, '#2a3648', 0.85)
		new_canvas_text(canvas, x + tw / 2, (y_top + y_bot) / 2 + 0.5, 5, 12 * s, t.text, t.color or '#ffffff', 1, t.strong)
		x = x + tw + gap
	end
	flush_canvas(canvas, info_ov, 2050)
end

local info_bar_timer = mp.add_periodic_timer(1.0, render_info_bar)

-- 控件显隐状态翻转时立即刷新徽标栏，避免 1s 轮询延迟导致慢半拍
local last_ctrl_vis_state = nil
mp.observe_property('user-data/yanzu/controls-visible', 'number', function(_, val)
	val = tonumber(val)
	local vis = val == nil or val > 0.05
	if vis ~= last_ctrl_vis_state then
		last_ctrl_vis_state = vis
		render_info_bar()
	end
end)

-- ---------------------------------------------------------------- 右键中文菜单

local function open_speed_menu()
	local speed = tonumber(mp.get_property('speed')) or 1
	local speed_list = {
		{ 0.5, '0.5x' }, { 0.75, '0.75x' }, { 1, '1.0x 原速' }, { 1.25, '1.25x' },
		{ 1.5, '1.5x' }, { 2, '2.0x' }, { 2.5, '2.5x' }, { 3, '3.0x' },
	}
	local items = {}
	for _, entry in ipairs(speed_list) do
		local v = entry[1]
		items[#items + 1] = {
			title = entry[2],
			value = 'set speed ' .. tostring(v),
			hint = (math.abs(speed - v) < 0.01) and '当前' or nil,
		}
	end
	local menu = {
		type = 'yanzu-speed-menu',
		title = '播放速度',
		search_style = 'disabled',
		items = items,
	}
	mp.commandv('script-message', 'open-menu', utils.format_json(menu))
end

local function open_yanzu_menu()
	local speed = tonumber(mp.get_property('speed')) or 1
	local paused = mp.get_property_bool('pause')
	local ontop = mp.get_property_bool('ontop')
	local loop = tostring(mp.get_property('loop-file') or 'no') ~= 'no'
	local info_on = get_ud('user-data/yanzu/info-enabled', true) ~= false
	local badges_on = get_ud('user-data/yanzu/badges-enabled', true) ~= false
	local sub_delay = tonumber(mp.get_property('sub-delay')) or 0
	local is_fs = mp.get_property_bool('fullscreen')

	local speed_items = {}
	local speed_list = {
		{ 0.5, '0.5x' }, { 0.75, '0.75x' }, { 1, '1.0x 原速' }, { 1.25, '1.25x' },
		{ 1.5, '1.5x' }, { 2, '2.0x' }, { 2.5, '2.5x' }, { 3, '3.0x' },
	}
	for _, entry in ipairs(speed_list) do
		local v = entry[1]
		speed_items[#speed_items + 1] = {
			title = entry[2],
			value = 'set speed ' .. tostring(v),
			hint = (math.abs(speed - v) < 0.01) and '当前' or nil,
		}
	end

	local speed_text = string.format('%.2f', speed):gsub('%.0+$', '.0'):gsub('(%.%d)0$', '%1') .. 'x'
	local now_pos = tonumber(mp.get_property('time-pos')) or 0
	local menu = {
		type = 'yanzu-menu',
		title = mp.get_property('media-title') or 'yanzubox 影院',
		search_style = 'disabled',
		items = {
			{ title = paused and '继续播放' or '暂停', value = 'cycle pause', icon = paused and 'play_arrow' or 'pause', hint = '空格' },
			{ title = '上一集', value = 'script-message yanzu-request prev-episode', hint = 'PgUp' },
			{ title = '下一集', value = 'script-message yanzu-request next-episode', hint = 'PgDn' },
			{
				title = string.format('片头（当前 %s）· 设为片头结束点', fmt_clock(now_pos)),
				value = 'script-message yanzu-mark-intro',
				icon = 'first_page',
				hint = intro_end_sec > 0 and ('已设 ' .. fmt_clock(intro_end_sec)) or '未设置',
			},
			{
				title = string.format('片尾（当前 %s）· 设为片尾开始点', fmt_clock(now_pos)),
				value = 'script-message yanzu-mark-outro',
				icon = 'last_page',
				hint = outro_start_sec > 0 and ('已设 ' .. fmt_clock(outro_start_sec)) or '未设置',
			},
			{ title = '清除本剧片头片尾设置', value = 'script-message yanzu-clear-intro-outro', icon = 'restart_alt' },
			{
				title = '画面与比例', icon = 'theaters',
				items = {
					{ title = '原始比例', value = 'set video-aspect-override no' },
					{ title = '16:9', value = 'set video-aspect-override "16:9"' },
					{ title = '4:3', value = 'set video-aspect-override "4:3"' },
					{ title = '2.35:1 宽银幕', value = 'set video-aspect-override "2.35:1"' },
					{ title = '1.85:1', value = 'set video-aspect-override "1.85:1"' },
					{ title = '拉伸铺满画面', value = 'set panscan 1.0' },
					{ title = '取消画面拉伸', value = 'set panscan 0' },
					{ title = '旋转画面 90°', value = 'cycle-values video-rotate 0 90 180 270' },
					{ title = '保存当前画面截图', value = 'script-message yanzu-screenshot', hint = 'S' },
				},
			},
			{
				title = '音频与音轨', icon = 'graphic_eq',
				items = {
					{ title = '选择音轨…', value = 'script-binding uosc/audio', hint = 'A' },
					{ title = '静音切换', value = 'cycle mute', hint = 'M' },
					{ title = '音量 +5', value = 'add volume 5' },
					{ title = '音量 -5', value = 'add volume -5' },
					{ title = '自动声道', value = 'set audio-channels auto-safe' },
					{ title = '立体声输出', value = 'set audio-channels stereo' },
					{ title = '5.1 声道输出', value = 'set audio-channels "5.1"' },
					{ title = '7.1 声道输出', value = 'set audio-channels "7.1"' },
				},
			},
			{
				title = '字幕', icon = 'subtitles',
				items = {
					{ title = '字幕列表与加载…', value = 'script-binding uosc/subtitles', hint = 'Ctrl+F' },
					{ title = '切换字幕', value = 'cycle sub', hint = 'J' },
					{ title = '关闭字幕', value = 'set sid no' },
					{ title = '字幕提前 0.5 秒', value = 'add sub-delay -0.5', hint = string.format('当前 %.1fs', sub_delay) },
					{ title = '字幕延后 0.5 秒', value = 'add sub-delay 0.5' },
					{ title = '字幕字号增大', value = 'add sub-scale 0.08' },
					{ title = '字幕字号减小', value = 'add sub-scale -0.08' },
				},
			},
			{
				title = '播放速度', icon = 'schedule',
				hint = speed_text,
				items = speed_items,
			},
			{
				title = '窗口与偏好设置', icon = 'bookmark',
				items = {
					{ title = is_fs and '退出全屏' or '进入全屏', value = 'cycle fullscreen', hint = 'Enter' },
					{ title = '窗口置顶', value = 'cycle ontop', hint = ontop and '已开启' or '已关闭' },
					{ title = '单集循环播放', value = 'cycle loop-file', hint = loop and '已开启' or '已关闭' },
					{ title = '画质与网络信息栏', value = 'script-message yanzu-info-toggle', hint = info_on and '已开启' or '已关闭' },
					{ title = '起播自动显示格式徽章', value = 'script-message yanzu-badges-toggle', hint = badges_on and '已开启' or '已关闭' },
					{ title = '现在显示一次格式徽章', value = 'script-message yanzu-badges-show', hint = 'F9' },
					{ title = '详细播放统计', value = 'script-binding stats/display-stats-toggle', hint = 'I' },
					{ title = '查看快捷键', value = 'script-binding uosc/keybinds' },
				},
			},
			{ title = '停止并关闭播放窗口', value = 'quit', icon = 'close' },
		},
	}
	mp.commandv('script-message', 'open-menu', utils.format_json(menu))
end

-- ---------------------------------------------------------------- 截图

local function save_screenshot()
	local dir = tostring(mp.get_property('options/screenshot-directory') or '')
	local title = tostring(mp.get_property('media-title') or 'yanzubox')
	title = title:gsub('[%c<>:"/\\|?*]', '_'):gsub('^%s+', ''):gsub('%s+$', ''):sub(1, 60)
	if title == '' then title = 'yanzubox' end
	local filename = title .. '-' .. os.date('%Y%m%d-%H%M%S') .. '.png'
	local full
	if dir ~= '' and dir ~= '~~desktop/' then
		utils.create_directories(dir)
		full = dir .. '\\' .. filename
	else
		full = filename
	end
	mp.command_native_async({
		name = 'screenshot-to-file',
		playback_only = false,
		args = { full, 'subtitles' },
	}, function(success)
		if success then
			mp.osd_message('截图已保存\n' .. full, 3)
		else
			mp.osd_message('截图保存失败', 2.5)
		end
	end)
end

-- ---------------------------------------------------------------- 事件与属性监听

mp.register_script_message('yanzu-open-menu', open_yanzu_menu)
mp.register_script_message('yanzu-open-speed', open_speed_menu)
mp.register_script_message('yanzu-badges-show', function() show_startup_badges(true) end)
mp.register_script_message('yanzu-badges-toggle', function()
	local next_val = not (get_ud('user-data/yanzu/badges-enabled', true) ~= false)
	set_ud('user-data/yanzu/badges-enabled', next_val)
	mp.osd_message(next_val and '起播格式徽章：已开启' or '起播格式徽章：已关闭', 2)
end)
mp.register_script_message('yanzu-info-toggle', function()
	local next_val = not (get_ud('user-data/yanzu/info-enabled', true) ~= false)
	set_ud('user-data/yanzu/info-enabled', next_val)
	render_info_bar()
	mp.osd_message(next_val and '画质与网络信息栏：已开启' or '画质与网络信息栏：已关闭', 2)
end)
mp.register_script_message('yanzu-screenshot', save_screenshot)
mp.register_script_message('yanzu-mark-intro', mark_intro_point)
mp.register_script_message('yanzu-mark-outro', mark_outro_point)
mp.register_script_message('yanzu-clear-intro-outro', clear_intro_outro_points)
mp.register_script_message('yanzu-request', function(action)
	if action == 'prev-episode' or action == 'next-episode' then
		push_yanzu_request({ action = action, ts = os.clock() })
	end
end)
mp.observe_property('user-data/yanzu/intro-end', 'number', function(_, v)
	intro_end_sec = math.max(0, math.floor(tonumber(v) or 0))
end)
mp.observe_property('user-data/yanzu/outro-start', 'number', function(_, v)
	outro_start_sec = math.max(0, math.floor(tonumber(v) or 0))
end)

local badge_retry_timer = nil
local function schedule_badge_check(tries)
	if badge_retry_timer then badge_retry_timer:kill(); badge_retry_timer = nil end
	badge_retry_timer = mp.add_timeout(1.0, function()
		badge_retry_timer = nil
		local vp = mp.get_property_native('video-params')
		if (vp and (vp.w or vp.width)) or tries >= 4 then
			show_startup_badges(false)
		else
			schedule_badge_check(tries + 1)
		end
	end)
end

mp.register_event('file-loaded', function()
	render_info_bar()
	if get_ud('user-data/yanzu/badges-enabled', true) ~= false then
		schedule_badge_check(1)
	end
end)

mp.register_event('end-file', function()
	clear_badges()
	if badge_retry_timer then badge_retry_timer:kill(); badge_retry_timer = nil end
end)

mp.observe_property('track-list', 'native', function(_, v)
	track_list = type(v) == 'table' and v or {}
	render_info_bar()
end)
for _, prop in ipairs({ 'video-params', 'hwdec-current', 'audio-params', 'pause' }) do
	mp.observe_property(prop, 'native', function() render_info_bar() end)
end

msg.info('yanzu-ui 影院增强脚本已加载')

