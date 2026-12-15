/** Convert a callback-based Chrome API call into a rejecting promise. */
function callChromeStorage(area, method, args, getLastError) {
    return new Promise((resolve, reject) => {
        try {
            area[method](...args, (result) => {
                const error = getLastError();
                if (error) {
                    reject(new Error(error.message || String(error)));
                    return;
                }
                resolve(result);
            });
        } catch (error) {
            reject(error);
        }
    });
}

module.exports = { callChromeStorage };
