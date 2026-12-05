(function attachBossCampus(scope) {
  function isBossCampus(hostname) {
    return hostname === "xiaoyuan.zhipin.com";
  }

  if (typeof require === "function") module.exports = { isBossCampus };
  else scope.ResumeProIsBossCampus = isBossCampus;
})(typeof self !== "undefined" ? self : globalThis);
