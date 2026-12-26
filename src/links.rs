//! Optional link cards. Network access is disabled by default. Resolve each hop
//! independently and pin the HTTP connection to a validated public address.
use crate::media;
use anyhow::{anyhow, bail, ensure, Result};
use dom_query::Document;
use reqwest::{
    blocking::{Client, Response},
    redirect::Policy,
};
use std::{
    io::Read,
    net::{IpAddr, ToSocketAddrs},
    time::Duration,
};
use url::Url;

pub(crate) fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, _, _] = v.octets();
            !v.is_private()
                && !v.is_loopback()
                && !v.is_documentation()
                && !v.is_link_local()
                && !v.is_multicast()
                && !v.is_broadcast()
                && a != 0
                && a < 224
                && !(a == 100 && (64..=127).contains(&b))
                && !(a == 198 && (18..=19).contains(&b))
                && !(a == 192 && b == 0)
        }
        IpAddr::V6(v) => {
            let s = v.segments();
            s[0] & 0xe000 == 0x2000
                && s[0] != 0x2002
                && !(s[0] == 0x2001 && (s[1] <= 0x01ff || s[1] == 0xdb8))
        }
    }
}
fn request(mut url: Url) -> Result<(Url, Response)> {
    for _ in 0..4 {
        ensure!(
            url.scheme() == "https"
                && url.port_or_known_default() == Some(443)
                && url.username().is_empty()
                && url.password().is_none(),
            "仅预览普通 HTTPS 链接"
        );
        let domain = url.domain().ok_or_else(|| anyhow!("无法预览此主机"))?;
        ensure!(
            domain.contains('.') && !domain.ends_with(".local") && !domain.ends_with(".localhost"),
            "不访问本地地址"
        );
        let addresses: Vec<_> = (domain, 443).to_socket_addrs()?.collect();
        ensure!(
            !addresses.is_empty() && addresses.iter().all(|a| public(a.ip())),
            "不访问内部网络地址"
        );
        let response = Client::builder()
            .redirect(Policy::none())
            .https_only(true)
            .no_proxy()
            .user_agent(concat!(
                "RustPaste/",
                env!("CARGO_PKG_VERSION"),
                " (link card)"
            ))
            .timeout(Duration::from_secs(5))
            .resolve_to_addrs(domain, &addresses)
            .build()?
            .get(url.clone())
            .send()?;
        if !response.status().is_redirection() {
            return Ok((url, response.error_for_status()?));
        }
        let Some(location) = response.headers().get("location") else {
            break;
        };
        url = url.join(location.to_str()?)?;
    }
    bail!("链接重定向次数过多")
}
fn parse(body: &str, base: &Url) -> (String, Option<Url>) {
    let dom = Document::from(body);
    let title = dom
        .select_single("meta[property='og:title']")
        .attr("content")
        .unwrap_or_else(|| dom.select_single("title").text());
    let title = title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(240)
        .collect();
    let image = dom
        .select_single("meta[property='og:image'],meta[name='twitter:image']")
        .attr("content")
        .and_then(|v| base.join(&v).ok());
    (title, image)
}
fn download_image(url: Url) -> Result<Vec<u8>> {
    let (_, response) = request(url)?;
    let mut data = Vec::new();
    response.take(6 * 1024 * 1024).read_to_end(&mut data)?;
    media::thumbnail(&media::decode(&data, false)?)
}
pub fn metadata(link: &str) -> Result<(String, Vec<u8>)> {
    let (base, response) = request(Url::parse(link.trim())?)?;
    let mut data = Vec::new();
    response.take(512 * 1024).read_to_end(&mut data)?;
    let (title, image) = parse(&String::from_utf8_lossy(&data), &base);
    let thumb = image
        .and_then(|url| download_image(url).ok())
        .unwrap_or_default();
    Ok((title, thumb))
}

#[derive(serde::Serialize)]
pub struct Article {
    pub title: String,
    pub paragraphs: Vec<String>,
    pub host: String,
}

fn article(markup: &str, url: &Url) -> Article {
    let dom = Document::from(markup);
    dom.select("script,style,noscript,iframe,nav,footer,form,aside,template,svg")
        .remove();
    let title = dom
        .select_single("title")
        .text()
        .trim()
        .chars()
        .take(220)
        .collect();
    let mut paragraphs = Vec::<String>::new();
    for selector in [
        "article p,article h2,article h3",
        "main p,main h2,main h3",
        "p",
    ] {
        for block in dom.select(selector).iter().take(96) {
            let plain = block
                .text()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if !plain.is_empty() {
                paragraphs.push(plain.chars().take(2800).collect());
            }
        }
        if !paragraphs.is_empty() {
            break;
        }
    }
    Article {
        title,
        paragraphs,
        host: url.host_str().unwrap_or_default().to_string(),
    }
}
pub fn read(link: &str) -> Result<Article> {
    let (url, response) = request(Url::parse(link.trim())?)?;
    let mut bytes = Vec::new();
    response.take(1024 * 1024).read_to_end(&mut bytes)?;
    let value = article(&String::from_utf8_lossy(&bytes), &url);
    ensure!(
        !value.paragraphs.is_empty(),
        "此网页没有可直接阅读的正文，请使用浏览器打开"
    );
    Ok(value)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reader_returns_inert_text_only() {
        let url = Url::parse("https://example.org/article").unwrap();
        let result=article("<nav><p>Nav</p></nav><title>Title</title><article><p>Go <i>now</i><script>alert(1)</script></p></article><footer><p>End</p></footer>",&url);
        assert_eq!(result.title, "Title");
        assert_eq!(result.paragraphs, ["Go now"]);
        assert_eq!(result.host, "example.org");
    }
    #[test]
    fn extracts_link_card_without_running_web_content() {
        let base = Url::parse("https://example.com/page").unwrap();
        let (title,image)=parse("<script>document.write('err')</script><title>Hello &amp; World</title><meta property='og:image' content='/img/a.png'>",&base);
        assert_eq!(title, "Hello & World");
        assert_eq!(image.unwrap().as_str(), "https://example.com/img/a.png");
        for addr in [
            "127.0.0.1",
            "192.168.0.1",
            "10.0.0.3",
            "::1",
            "::ffff:127.0.0.1",
            "169.254.1.2",
            "fe80::1",
        ] {
            assert!(!public(addr.parse().unwrap()));
        }
    }
}
