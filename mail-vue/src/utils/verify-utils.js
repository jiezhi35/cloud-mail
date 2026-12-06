export function isEmail(email) {
    const reg = /^[a-zA-Z0-9!#$%&'*+/=?^_`{|}~.-]+@([\p{L}0-9-]+\.)+(?:[\p{L}]{2,}|xn--[a-zA-Z0-9-]{2,})$/u;
    return reg.test(email);
}

export function isDomain(str) {
    return /^(?!:\/\/)([\p{L}0-9-]+\.)+(?:[\p{L}]{2,}|xn--[a-zA-Z0-9-]{2,})$/u.test(str);
}

export function isIpUrl(url) {
    if (!url) return false
    try {
        const { hostname } = new URL(url.startsWith('http') ? url : 'https://' + url)
        if (/^(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)$/.test(hostname)) {
            return true
        }
        return hostname.includes(':')
    } catch {
        return false
    }
}
