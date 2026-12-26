# ZovoCard 固定 IP HTTPS 中转部署任务说明（可直接交给 AI 执行）

> **给执行 AI 的说明**：你正在一台**日本 Linux 服务器**上部署一个极简、无状态的 HTTPS 反向代理中转服务。请先检查服务器现有环境（避免影响已有网站或端口），再按本文档完成配置、自检，并在最后输出「交付信息」发回给调用方。

---

## 1. 背景与目标

调用方商城运行在 Cloudflare Workers 上，出口 IP 不固定；而上游 **ZovoCard 开放 API** 强制开启了 **IP 白名单**。因此需要借用这台拥有**固定公网 IP** 的日本服务器做一层极简 HTTPS 中转：

```text
Cloudflare Worker
  ──(HTTPS + Header: X-Relay-Token)──▶ 本机中转 https://<RELAY_DOMAIN>
                                           ──(固定出口 IP，剥离 X-Relay-Token)──▶ ZovoCard API
```

### 核心边界（必须遵守）
1. **无状态、不落盘**：不保存 ZovoCard 的 `X-API-Key`，不建数据库，不记录请求体、响应体及 `X-API-Key` / `X-Relay-Token` 请求头。
2. **不影响服务器现有业务**：部署前必须先检查 80/443 端口占用情况；如果已有 Nginx / Caddy / OpenResty / 宝塔 / 1Panel，**直接新增独立站点配置**，禁止覆盖现有站点或重复安装冲突服务。
3. **只放行白名单路径**：只转发 `/sandbox/openapi/v1/*` 和 `/prod/openapi/v1/*`，其余路径一律返回 `404`；未携带正确 `X-Relay-Token` 的请求一律返回 `401`。

---

## 2. 接口协议与转发规范（必须严格一致）

调用方代码（`worker/zovocard/client.ts`）对中转的硬性要求如下：

| 项目 | 要求 |
|---|---|
| 协议与地址 | 必须是标准 `https://<域名>`（443 端口，无路径前缀、无查询参数），证书必须有效（Let's Encrypt 等受信任 CA，**不能用自签名证书**） |
| 鉴权方式 | 校验请求头 `X-Relay-Token` 是否等于预设随机令牌（16–256 位可见 ASCII，建议 `openssl rand -hex 32`） |
| 鉴权失败 | 缺少或错误时，**先于转发**直接返回 `HTTP 401` |
| 令牌剥离 | 转发给上游前，**必须移除 `X-Relay-Token` 请求头**，不要透传给 ZovoCard |
| 沙盒路由 | `/sandbox/openapi/v1/*` → 去掉 `/sandbox` 前缀 → 转发至 `https://sandbox.zovocard.com/openapi/v1/*`（`Host: sandbox.zovocard.com`，开启上游 SNI） |
| 生产路由 | `/prod/openapi/v1/*` → 去掉 `/prod` 前缀 → 转发至 `https://zovocard.com/openapi/v1/*`（`Host: zovocard.com`，开启上游 SNI） |
| 其他路径 | 携带正确令牌但访问其他路径时，返回 `HTTP 404` |
| 透传内容 | 原样透传 `GET`/`POST` 方法、Query 参数、请求体，以及 `Accept`、`Content-Type`、`X-API-Key`、`Idempotency-Key` 等请求头；原样返回上游 HTTP 状态码与响应体（不自动跟随上游 3xx 重定向） |
| 超时设置 | 读取上游响应超时 **≥ 100 秒**（下单接口 `POST .../orders` 调用方超时为 90 秒，代理超时过短会导致 504） |
| 请求体大小 | 允许至少 `2m`（下单携带 Session JSON） |

---

## 3. 执行步骤（请 AI 按顺序检查与操作）

### 第一步：检查服务器环境与出口 IP（日本服务器重点注意 IPv6）

```bash
# 1. 查看系统与 80/443 端口现有服务
cat /etc/os-release
sudo ss -tlnp | grep -E ':80\b|:443\b' || true

# 2. 查看固定出口 IP（分别查 IPv4 和 IPv6）
curl -4 -sS https://ifconfig.me && echo ""
curl -6 -sS --max-time 5 https://ifconfig.me 2>/dev/null && echo "" || echo "no-ipv6"

# 3. 检查本机访问 ZovoCard 上游是否通畅，以及实际走了 IPv4 还是 IPv6
curl -sS -o /dev/null -w "sandbox http=%{http_code} remote=%{remote_ip} local=%{local_ip}\n" \
  "https://sandbox.zovocard.com/openapi/v1/gpt-direct/plans?product=gpt"
curl -sS -o /dev/null -w "prod    http=%{http_code} remote=%{remote_ip} local=%{local_ip}\n" \
  "https://zovocard.com/openapi/v1/gpt-direct/plans?product=gpt"
```

> **日本 VPS 特别注意（IPv4/IPv6 双栈坑）**：
> 日本机房（Vultr、Linode、ConoHa、AWS Tokyo 等）经常默认开启 IPv6。如果服务器出站走了 IPv6，而 ZovoCard 白名单只填了 IPv4，就会触发 `403 ip_access_restricted`。
> - **推荐做法**：把实际出站的 IPv4（以及若 `local_ip` 为 IPv6 时的 IPv6）都记录下来交给调用方填入白名单；或者在代理/系统层面优先使用 IPv4 出站。

---

### 第二步：确认域名与 DNS 解析

域名二选一（与调用方确认）：
- **方案 A（推荐）**：使用调用方域名 `zovo-relay.opensun.store`（先将本机公网 IPv4 发给调用方，由调用方添加 **DNS Only / 灰云** A 记录，生效后再申请证书）。
- **方案 B**：使用本机已有域名下的子域名（例如 `zovo-relay.<你的域名>`），同样必须 **直连本机 IP（不要套 Cloudflare 橙云代理）**。

确认解析已生效后再继续：
```bash
dig +short <RELAY_DOMAIN> A
```

---

### 第三步：生成中转令牌

```bash
openssl rand -hex 32
```
记为 `<RELAY_TOKEN>`，后续注入环境变量或受保护配置文件（权限 `600`，不要提交到任何公开仓库）。

---

### 第四步：配置反向代理（按服务器现状二选一）

#### 情况 A：使用 Caddy（80/443 空闲，或本机已用 Caddy）

若未安装 Caddy（Ubuntu/Debian）：
```bash
sudo apt update
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```

在 `/etc/caddy/Caddyfile` 中**追加**站点配置（若已有其他站点，保留原内容不要删除）：
```caddyfile
<RELAY_DOMAIN> {
	@unauth not header X-Relay-Token {$ZOVO_RELAY_TOKEN}
	route {
		respond @unauth 401

		handle_path /sandbox/* {
			@allowed path /openapi/v1/*
			reverse_proxy @allowed https://sandbox.zovocard.com {
				header_up Host sandbox.zovocard.com
				header_up -X-Relay-Token
				transport http {
					response_header_timeout 100s
					dial_timeout 15s
				}
			}
			respond 404
		}

		handle_path /prod/* {
			@allowed path /openapi/v1/*
			reverse_proxy @allowed https://zovocard.com {
				header_up Host zovocard.com
				header_up -X-Relay-Token
				transport http {
					response_header_timeout 100s
					dial_timeout 15s
				}
			}
			respond 404
		}

		respond 404
	}
}
```

将令牌通过 systemd 环境变量注入（不要明文写死在 Caddyfile）：
```bash
sudo mkdir -p /etc/systemd/system/caddy.service.d
sudo tee /etc/systemd/system/caddy.service.d/zovo-relay.conf > /dev/null <<'EOF'
[Service]
Environment="ZOVO_RELAY_TOKEN=<RELAY_TOKEN>"
EOF
sudo chmod 600 /etc/systemd/system/caddy.service.d/zovo-relay.conf
sudo systemctl daemon-reload
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl restart caddy
```

> 说明：`route` 块保证了**严格先鉴权再转发**，不会被 Caddy 自动重排指令顺序。

---

#### 情况 B：本机已运行 Nginx（80/443 被 Nginx 占用）

1. 先用 `certbot`（或服务器现有 acme.sh / 面板）为 `<RELAY_DOMAIN>` 签发受信任 HTTPS 证书。
2. 新增独立配置文件 `/etc/nginx/conf.d/zovo-relay.conf`（权限 `600` 或按需保护，**勿修改其他站点**）：

```nginx
server {
    listen 443 ssl http2;
    # 若仅想走 IPv4 接入，可不监听 [::]:443
    server_name <RELAY_DOMAIN>;

    ssl_certificate     /etc/letsencrypt/live/<RELAY_DOMAIN>/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/<RELAY_DOMAIN>/privkey.pem;

    # 不记录敏感业务路径与请求体
    access_log off;
    client_max_body_size 2m;

    # 1. 强制先校验中转令牌
    if ($http_x_relay_token != "<RELAY_TOKEN>") {
        return 401;
    }

    # 2. 沙盒中转：/sandbox/openapi/v1/* -> https://sandbox.zovocard.com/openapi/v1/*
    location ^~ /sandbox/openapi/v1/ {
        proxy_pass https://sandbox.zovocard.com/openapi/v1/;
        proxy_ssl_server_name on;
        proxy_ssl_name sandbox.zovocard.com;
        proxy_http_version 1.1;
        proxy_set_header Host sandbox.zovocard.com;
        proxy_set_header Connection "";
        proxy_set_header X-Relay-Token "";
        proxy_pass_request_headers on;
        proxy_connect_timeout 15s;
        proxy_send_timeout 100s;
        proxy_read_timeout 100s;
        proxy_redirect off;
    }

    # 3. 生产中转：/prod/openapi/v1/* -> https://zovocard.com/openapi/v1/*
    location ^~ /prod/openapi/v1/ {
        proxy_pass https://zovocard.com/openapi/v1/;
        proxy_ssl_server_name on;
        proxy_ssl_name zovocard.com;
        proxy_http_version 1.1;
        proxy_set_header Host zovocard.com;
        proxy_set_header Connection "";
        proxy_set_header X-Relay-Token "";
        proxy_pass_request_headers on;
        proxy_connect_timeout 15s;
        proxy_send_timeout 100s;
        proxy_read_timeout 100s;
        proxy_redirect off;
    }

    # 4. 其余路径一律拒绝
    location / {
        return 404;
    }
}
```

校验并重载 Nginx：
```bash
sudo nginx -t && sudo systemctl reload nginx
```

---

## 4. 部署后必做自检（全部通过才算完成）

把 `<RELAY_DOMAIN>` 和 `<RELAY_TOKEN>` 替换为实际值，逐条执行：

```bash
# 1. 无令牌请求 → 必须返回 401
curl -sS -o /dev/null -w "1_no_token=%{http_code}\n" \
  "https://<RELAY_DOMAIN>/sandbox/openapi/v1/gpt-direct/plans?product=gpt"

# 2. 错误令牌请求 → 必须返回 401
curl -sS -o /dev/null -w "2_bad_token=%{http_code}\n" \
  -H "X-Relay-Token: wrong-token" \
  "https://<RELAY_DOMAIN>/sandbox/openapi/v1/gpt-direct/plans?product=gpt"

# 3. 正确令牌 + 非白名单路径 → 必须返回 404
curl -sS -o /dev/null -w "3_unknown_path=%{http_code}\n" \
  -H "X-Relay-Token: <RELAY_TOKEN>" \
  "https://<RELAY_DOMAIN>/anything"

# 4. 正确令牌 + 沙盒路径（不带 X-API-Key）→ 应穿透到 ZovoCard 并返回上游 JSON（通常为 401/403 缺少 API Key，而非 502/504/404）
curl -i -sS -H "X-Relay-Token: <RELAY_TOKEN>" \
  "https://<RELAY_DOMAIN>/sandbox/openapi/v1/gpt-direct/plans?product=gpt" | head -n 20

# 5. 正确令牌 + 生产路径（不带 X-API-Key）→ 同上，应返回 ZovoCard 上游响应而非 502/504/404
curl -i -sS -H "X-Relay-Token: <RELAY_TOKEN>" \
  "https://<RELAY_DOMAIN>/prod/openapi/v1/gpt-direct/plans?product=gpt" | head -n 20
```

### 预期通过标准
- `1_no_token=401`
- `2_bad_token=401`
- `3_unknown_path=404`
- 第 4、5 条：TLS 握手正常（无证书错误），返回的是 ZovoCard 上游的 JSON 错误（如未提供 API Key），**不是** 502/504/404。

---

## 5. 完成后请发回给调用方的交付信息

部署并自检通过后，请把以下 3 项通过私密渠道发回给我（**不要发在公开群或提交到 Git**）：

1. **中转地址（`ZOVO_RELAY_URL`）**：`https://<RELAY_DOMAIN>`
2. **中转令牌（`ZOVO_RELAY_TOKEN`）**：`<RELAY_TOKEN>`
3. **日本服务器实际出口 IP**：
   - 公网 IPv4：`x.x.x.x`
   - 公网 IPv6（若 `curl` 探测出站走了 IPv6 则一并提供）：`xxxx:...`

> 我拿到这 3 项后，只需两步即可联调上线：
> 1. 把你的出口 IP 填入 ZovoCard 开发者后台（沙盒 & 生产 API Key 白名单）；
> 2. 在我的 Cloudflare Worker 中配置 `ZOVO_RELAY_URL` 与 `ZOVO_RELAY_TOKEN` Secret。
