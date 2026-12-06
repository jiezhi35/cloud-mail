const verifyUtils = {
	isEmail(str) {
		return /^[a-zA-Z0-9!#$%&'*+/=?^_`{|}~.-]+@([\p{L}0-9-]+\.)+(?:[\p{L}]{2,}|xn--[a-zA-Z0-9-]{2,})$/u.test(str);
	},
	isDomain(str) {
		return /^(?!:\/\/)([\p{L}0-9-]+\.)+(?:[\p{L}]{2,}|xn--[a-zA-Z0-9-]{2,})$/u.test(str);
	}
}

export default verifyUtils
