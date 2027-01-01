#!/bin/sh

# shellcheck disable=SC1091,SC2154

# e 返り値が0以外で停止
# u 未定義の変数参照で停止
set -eu

# ====== 変数の設定 ======
# ロケールの設定
export LC_ALL=C
export LANG=C

# GNU coreutilsの挙動をPOSIXに準拠
export POSIXLY_CORRECT=1

# 独自コマンドへPATHを通す
tmp_path="$(cd "$(dirname "${0}")/../bin" && pwd)"
export PATH="${PATH}:${tmp_path}"

# shmpd.confの有無を確認
if [ -f settings/shmpd.conf ] ; then

	# 設定ファイルを読み込み
	. settings/shmpd.conf

else

	# デフォルトの環境変数を代入
	export MPD_HOST="127.0.0.1"
	export MPD_PORT="6600"

	stylesheet="modern.css"

fi

# 設定値の補完
stylesheet="${stylesheet:-modern.css}"
img_server_host="${img_server_host-}"
img_server_port="${img_server_port-}"

# X共有設定のデフォルト値(変数が未定義の場合のみ代入,空文字は設定値として扱う)
x_share_enabled="${x_share_enabled-yes}"
x_share_hashtags="${x_share_hashtags-NowPlaying}"
x_share_template="${x_share_template:-%artist% - %title% (%album%)}"

# カバーアートの代替画像
cover_fallback="/cgi-bin/image/cover-fallback.svg"

# POSTボディの読み捨て
cat > /dev/null

# クエリを変数展開し代入
query_check="${QUERY_STRING#*\=}"

# URLのホスト名を取得
url_hostname="$(cgi_host)"
# ====== 変数の設定ここまで ======


# ===== 関数の宣言 ======
# HTML特殊文字の脱出
html_escape () {

	sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'

}

# クエリをmpcコマンドとして実行
mpc_action () {

	# クエリ値を加工
	echo "${query_check}" |

	sed -e "s/_\-/ \-/g" -e "s/_\%2B/ \+/g" -e "s/\%25/\%/g" |

	# mpcのエラー出力ごと渡す
	xargs mpc 2>&1

}

# カバーアートのURL取得
coverart_url () {

	# 変数img_server_host,img_server_portの有無を確認
	if [ -z "${img_server_host}" ] || [ -z "${img_server_port}" ] ; then

		return 0

	fi

	# 停止中やストリームURLは対象外
	case "${current_file}" in

		""|http://*|https://*)
			return 0
			;;

		*/*)
			song_path="${current_file%/*}"
			;;

		*)
			song_path=""
			;;

	esac

	# ルート直下の楽曲はWebルートのFolder.jpgを参照
	if [ -z "${song_path}" ] ; then

		printf 'http://%s:%s/Folder.jpg' "${img_server_host}" "${img_server_port}"
		return 0

	fi

	# パス区切りのスラッシュは保ち,セグメント単位でURLエンコード
	# bin/urlencodeはスラッシュもエンコードするため分割して適用する
	encoded_path=""
	rest_path="${song_path}"

	while [ -n "${rest_path}" ] ; do

		segment="${rest_path%%/*}"

		case "${rest_path}" in

			*/*)
				rest_path="${rest_path#*/}"
				separator="/"
				;;

			*)
				rest_path=""
				separator=""
				;;

		esac

		encoded_segment="$(printf '%s' "${segment}" | urlencode)"
		encoded_path="${encoded_path}${encoded_segment}${separator}"

	done

	# カバーアートのURLを出力
	printf 'http://%s:%s/%s/Folder.jpg' "${img_server_host}" "${img_server_port}" "${encoded_path}"

}

# 次の曲の表示
next_song () {

	# "mpc queued"を変数に代入
	queued="$(mpc queued 2>/dev/null || :)"

	# "queued"があれば真,なければ偽
	if [ -n "${queued}" ] ; then

		# 真の場合は"queued"をHTMLエスケープして表示
		printf '%s' "${queued}" | html_escape

	else

		# 偽の場合はメッセージを表示
		printf '%s' "next song not found"

	fi

}

# X(旧Twitter)の共有用Intent URLの生成
x_share_url () {

	# 共有機能が無効の場合は空を出力
	if [ "${x_share_enabled}" != "yes" ] ; then

		echo ""
		return

	fi

	# 取得済みのタグを共有用変数へ代入
	share_uri="${current_file}"
	share_artist="${current_artist}"
	share_title="${current_title}"
	share_album="${current_album}"
	share_stream="${current_stream}"

	# 再生中でない場合(URIが空)は空を出力
	if [ -z "${share_uri}" ] ; then

		echo ""
		return

	fi

	# タグが揃っている曲はテンプレートより本文を生成
	if [ -n "${share_artist}" ] && [ -n "${share_title}" ] && [ -n "${share_album}" ] ; then

		share_text="${current_share_text}"

	# アルバム名が無い曲はアーティスト名とタイトルのみ
	elif [ -n "${share_artist}" ] && [ -n "${share_title}" ] ; then

		share_text="Now Playing: ${share_artist} - ${share_title}"

	# タイトルが無い曲はアーティスト名のみ
	elif [ -n "${share_artist}" ] ; then

		share_text="Now Playing: ${share_artist}"

	# アーティスト名が無い曲(ラジオ等)はタイトルのみ
	elif [ -n "${share_title}" ] ; then

		share_text="Now Playing: ${share_title}"

	# タグが全く無い場合はストリーム名,URIの順で代替
	else

		if [ -z "${share_stream}" ] ; then

			share_stream="${share_uri}"

		fi

		share_text="Now Playing: ${share_stream}"

	fi

	# 本文をURLエンコードしてIntent URLを出力
	printf 'https://twitter.com/intent/tweet?text=%s' "$(printf '%s' "${share_text}" | urlencode)"

	# ハッシュタグの付与
	if [ -n "${x_share_hashtags}" ] ; then

		printf '&hashtags=%s' "$(printf '%s' "${x_share_hashtags}" | urlencode)"

	fi

}
# ===== 関数の宣言ここまで ======


# ====== HTML ======
# MPDへの疎通確認
check_mpd_connection "settings/shmpd.conf"

echo "Content-type: text/html"
echo ""

# クエリが指定された場合はNow Playingの取得前に実行
action_status=0
action_output=""
if [ -n "${query_check}" ] && [ "${query_check}" != "status" ] ; then

	if action_output="$(mpc_action)" ; then
		action_status=0
	else
		action_status=$?
	fi

fi

# 現在の曲情報を取得(区切り文字はUnit Separator)
sep="$(printf '\037')"
current_info="$(mpc current -f "%file%${sep}%artist%${sep}%title%${sep}%album%${sep}%name%${sep}${x_share_template}" 2>/dev/null || :)"

# 取得結果を各タグに分割(欠落時は空文字)
current_file="${current_info%%"${sep}"*}"
current_rest="${current_info#*"${sep}"}"
current_artist="${current_rest%%"${sep}"*}"
current_rest="${current_rest#*"${sep}"}"
current_title="${current_rest%%"${sep}"*}"
current_rest="${current_rest#*"${sep}"}"
current_album="${current_rest%%"${sep}"*}"
current_stream="${current_rest#*"${sep}"}"
current_share_text="${current_stream#*"${sep}"}"
current_stream="${current_stream%%"${sep}"*}"

# MPDのステータスを取得
if [ "${action_status}" -ne 0 ] ; then

	status_text="${action_output}"

else

	status_text="$(mpc status 2>&1 || :)"

fi

# 再生状態の判定
if [ -n "${current_file}" ] ; then

	case "${status_text}" in

		*"[paused]"*)
			state_label="Paused"
			state_class="paused"
			;;

		*"[playing]"*)
			state_label="Playing"
			state_class="playing"
			;;

		*)
			state_label="Stopped"
			state_class="stopped"
			;;

	esac

else

	state_label="Stopped"
	state_class="stopped"

fi

# ステータス表示をHTML化(現在の曲行はNow Playingと重複するため除外)
if [ -n "${current_file}" ] && [ "${action_status}" -eq 0 ] ; then

	status_text="$(printf '%s\n' "${status_text}" | sed '1d')"

fi

if [ -n "${status_text}" ] ; then

	status_html="$(printf '%s\n' "${status_text}" | html_escape | mpc_status2html -v url_hostname="${url_hostname}")"

else

	status_html=""

fi

# X共有リンクの生成(停止中,無効時は空)
share_intent_url="$(x_share_url)"

if [ -n "${share_intent_url}" ] ; then

	# HTML属性用に"&"をエスケープ
	share_intent_url_html="$(printf '%s' "${share_intent_url}" | sed -e 's/&/\&amp;/g')"

	share_link="<p class=\"share-row\"><a class=\"share-link\" href=\"${share_intent_url_html}\" target=\"_blank\" rel=\"noopener noreferrer\"><span class=\"icon\" aria-hidden=\"true\">&#x1f4e4;&#xfe0e;</span> Share on X</a></p>"

else

	share_link=""

fi

# カバーアートのURLと代替画像の決定
cover_url="$(coverart_url)"

if [ -n "${cover_url}" ] ; then

	cover_src="$(printf '%s' "${cover_url}" | html_escape)"

else

	cover_src="${cover_fallback}"

fi

# 曲名,アーティスト,アルバムの表示値(タグ欠落やラジオにも対応)
if [ -n "${current_file}" ] ; then

	if [ -n "${current_title}" ] ; then

		display_title="${current_title}"

	elif [ -n "${current_stream}" ] ; then

		display_title="${current_stream}"

	else

		case "${current_file}" in

			http://*|https://*)
				display_title="${current_file}"
				;;

			*)
				display_title="${current_file##*/}"
				;;

		esac

	fi

	if [ -n "${current_artist}" ] ; then

		display_artist="${current_artist}"

	elif [ -n "${current_title}" ] && [ -n "${current_stream}" ] ; then

		display_artist="${current_stream}"

	else

		case "${current_file}" in

			http://*|https://*)
				display_artist="Web Radio"
				;;

			*)
				display_artist="Unknown Artist"
				;;

		esac

	fi

	display_album="${current_album}"

else

	display_title="Nothing Playing"
	display_artist="Select a track from Directory or Queue"
	display_album=""

fi

# HTMLエスケープ
display_title_html="$(printf '%s' "${display_title}" | html_escape)"
display_artist_html="$(printf '%s' "${display_artist}" | html_escape)"
display_album_html="$(printf '%s' "${display_album}" | html_escape)"
state_label_html="$(printf '%s' "${state_label}" | html_escape)"
stylesheet_html="$(printf '%s' "${stylesheet}" | html_escape)"
url_hostname_html="$(printf '%s' "${url_hostname}" | html_escape)"
mpd_host_html="$(printf '%s' "${MPD_HOST}" | html_escape)"
mpd_port_html="$(printf '%s' "${MPD_PORT}" | html_escape)"

if [ -n "${display_album}" ] ; then

	album_html="<p class=\"track-album\">${display_album_html}</p>"

else

	album_html=""

fi

cat << EOS
<!DOCTYPE html>
<html lang="ja">

	<head>

		<meta charset="UTF-8">
		<meta name="viewport" content="width=device-width, initial-scale=1.0">
		<link rel="stylesheet" href="/cgi-bin/stylesheet/${stylesheet_html}">
		<link rel="icon" type="image/svg+xml" href="/cgi-bin/image/favicon.svg">
		<link rel="apple-touch-icon" href="/cgi-bin/image/favicon.ico">
		<title>HOME - sh-MPD:${url_hostname_html} -</title>

	</head>

	<body>

		<header class="app-header">
			<div class="brand">
				<h1>sh-MPD</h1>
				<p class="tagline">MPD web player</p>
			</div>
			<p class="host-info"><strong>Host:</strong> ${mpd_host_html} | <strong>Port:</strong> ${mpd_port_html}</p>
		</header>

		<main>
			<section class="now-playing" aria-labelledby="now-playing-title">
				<h2 id="now-playing-title">Now Playing</h2>
				<div class="now-playing-body">
					<div class="cover-wrap">
						<img class="cover-art" src="${cover_src}" alt="Cover Art" onerror="this.onerror=null;this.src='/cgi-bin/image/cover-fallback.svg';">
					</div>
					<div class="track-info">
						<p class="state-badge state-${state_class}">${state_label_html}</p>
						<p class="track-title">${display_title_html}</p>
						<p class="track-artist">${display_artist_html}</p>
						${album_html}
						${share_link}
					</div>
					<pre class="status-output">${status_html}</pre>
				</div>
			</section>

			<form name="control_form" method="GET" class="player-controls">
				<section class="transport" aria-label="Playback controls">
					<div class="transport-row">
						<button type="submit" name="button" value="prev" class="control-btn transport-btn">
							<span class="icon" aria-hidden="true">&#x23ee;&#xfe0e;</span>
							<span class="control-label">Prev</span>
						</button>
						<button type="submit" name="button" value="toggle" class="control-btn transport-btn primary">
							<span class="icon" aria-hidden="true">&#x23ef;&#xfe0e;</span>
							<span class="control-label">Play/Pause</span>
						</button>
						<button type="submit" name="button" value="stop" class="control-btn transport-btn">
							<span class="icon" aria-hidden="true">&#x23f9;&#xfe0e;</span>
							<span class="control-label">Stop</span>
						</button>
						<button type="submit" name="button" value="next" class="control-btn transport-btn">
							<span class="icon" aria-hidden="true">&#x23ed;&#xfe0e;</span>
							<span class="control-label">Next</span>
						</button>
					</div>
				</section>

				<section class="secondary-controls" aria-label="More controls">
					<div class="secondary-grid">
						<div class="control-group">
							<h3>Volume</h3>
							<div class="button-row">
								<button type="submit" name="button" value="volume_-100" class="control-btn">
									<span class="icon" aria-hidden="true">&#x1f507;&#xfe0e;</span>
									<span class="control-label">Mute</span>
								</button>
								<button type="submit" name="button" value="volume_-5" class="control-btn">
									<span class="icon" aria-hidden="true">&#x1f509;&#xfe0e;</span>
									<span class="control-label">Vol -</span>
								</button>
								<button type="submit" name="button" value="volume_+5" class="control-btn">
									<span class="icon" aria-hidden="true">&#x1f50a;&#xfe0e;</span>
									<span class="control-label">Vol +</span>
								</button>
							</div>
						</div>

						<div class="control-group">
							<h3>Playback modes</h3>
							<div class="button-row">
								<button type="submit" name="button" value="repeat" class="control-btn">
									<span class="icon" aria-hidden="true">&#x1f501;&#xfe0e;</span>
									<span class="control-label">Repeat</span>
								</button>
								<button type="submit" name="button" value="random" class="control-btn">
									<span class="icon" aria-hidden="true">&#x1f3b2;&#xfe0e;</span>
									<span class="control-label">Random</span>
								</button>
								<button type="submit" name="button" value="single" class="control-btn">
									<span class="icon" aria-hidden="true">&#x1f522;&#xfe0e;</span>
									<span class="control-label">Single</span>
								</button>
								<button type="submit" name="button" value="shuffle" class="control-btn">
									<span class="icon" aria-hidden="true">&#x1f500;&#xfe0e;</span>
									<span class="control-label">Shuffle</span>
								</button>
							</div>
						</div>

						<div class="control-group">
							<h3>Seek and queue</h3>
							<div class="button-row">
								<button type="submit" name="button" value="seek_-5%" class="control-btn">
									<span class="icon" aria-hidden="true">&#x23ea;&#xfe0e;</span>
									<span class="control-label">Seek -</span>
								</button>
								<button type="submit" name="button" value="seek_+5%" class="control-btn">
									<span class="icon" aria-hidden="true">&#x23e9;&#xfe0e;</span>
									<span class="control-label">Seek +</span>
								</button>
								<button type="submit" name="button" value="status" class="control-btn">
									<span class="icon" aria-hidden="true">&#x1f4ca;&#xfe0e;</span>
									<span class="control-label">Status</span>
								</button>
								<button type="submit" name="button" value="clear" class="control-btn">
									<span class="icon" aria-hidden="true">&#x1f5d1;&#xfe0e;</span>
									<span class="control-label">Clear</span>
								</button>
								<button type="submit" name="button" value="update" class="control-btn">
									<span class="icon" aria-hidden="true">&#x1f504;&#xfe0e;</span>
									<span class="control-label">Update DB</span>
								</button>
							</div>
						</div>
					</div>
				</section>
			</form>

			<section class="next-queue" aria-labelledby="next-queue-title">
				<h2 id="next-queue-title">Next in Queue</h2>
				<form name="next_form" method="GET">
					<button type="submit" name="button" value="next" class="control-btn next-song-btn">
						<span class="icon" aria-hidden="true">&#x23ed;&#xfe0e;</span>
						<span class="next-song-label">$(next_song)</span>
					</button>
				</form>
			</section>

		</main>

		<aside>
			<nav aria-labelledby="menu-title">
				<h2 id="menu-title">Menu</h2>
				<ul>
					<li><a href="queued/queued.cgi"><span class="icon" aria-hidden="true">&#x1f4cb;&#xfe0e;</span>Queued</a></li>
					<li><a href="directory/directory.cgi"><span class="icon" aria-hidden="true">&#x1f4c1;&#xfe0e;</span>Directory</a></li>
					<li><a href="playlist/playlist.cgi"><span class="icon" aria-hidden="true">&#x1f4dd;&#xfe0e;</span>Playlist</a></li>
					<li><a href="settings/settings.cgi"><span class="icon" aria-hidden="true">&#x2699;&#xfe0e;</span>Settings</a></li>
					<li><a href="schedule/schedule.cgi"><span class="icon" aria-hidden="true">&#x23f0;&#xfe0e;</span>Schedule</a></li>
				</ul>
			</nav>

			<section aria-labelledby="stats-title">
				<h2 id="stats-title">MPD Statistics</h2>
				<pre class="stats">$(mpc stats 2>/dev/null | html_escape)</pre>
			</section>
		</aside>

		<footer class="app-footer">
			<h2>Links</h2>
			<p><a href="https://github.com/tekkamelon/sh-mpd">GitHub Repository</a></p>
			<p>Reference: <a href="https://github.com/ShellShoccar-jpn/misc-tools">urldecode</a></p>
		</footer>

	</body>

</html>
EOS
# ====== HTMLここまで ======
