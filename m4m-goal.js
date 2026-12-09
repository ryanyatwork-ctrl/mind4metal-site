/*
 * Mind4Metal 2027 Licensing Fund progress bar.
 *
 * TO UPDATE THE BAR: change RAISED below to the total dollars received so far,
 * commit, and push. Every bar on the site (homepage station console and the
 * Support page) reads from this one file.
 */
(function () {
  var RAISED = 0;     // dollars received so far
  var GOAL = 1000;    // goal in dollars
  var YEAR = 2027;    // licensing year the fund covers

  var boxes = document.querySelectorAll('.m4m-goal');
  if (!boxes.length) return;

  if (!document.getElementById('m4m-goal-css')) {
    var css = document.createElement('style');
    css.id = 'm4m-goal-css';
    css.textContent =
      '.m4m-goal{display:block;text-decoration:none;color:inherit;}' +
      '.m4m-goal-top{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:7px;}' +
      '.m4m-goal-label{font-family:"Oswald",sans-serif;font-size:11px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:var(--fire2,#ff8800);}' +
      '.m4m-goal-amt{font-family:"Oswald",sans-serif;font-size:13px;font-weight:600;letter-spacing:.04em;color:#fff;white-space:nowrap;}' +
      '.m4m-goal-amt span{color:var(--silver2,#8a94a0);font-weight:400;}' +
      '.m4m-goal-track{height:10px;border-radius:6px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.1);overflow:hidden;}' +
      '.m4m-goal-fill{height:100%;min-width:0;border-radius:6px;background:linear-gradient(90deg,#ff5500,#ff8800);box-shadow:0 0 12px rgba(255,85,0,.55);transition:width .8s ease;}' +
      '.m4m-goal-note{margin-top:7px;font-size:12px;line-height:1.45;letter-spacing:.03em;color:rgba(221,225,232,.55);}' +
      '.m4m-goal.compact{padding:10px 12px;border:1px solid rgba(255,85,0,.28);border-radius:5px;background:rgba(255,85,0,.05);transition:all .18s;}' +
      '.m4m-goal.compact:hover,.m4m-goal.compact:focus-visible{border-color:rgba(255,85,0,.55);background:rgba(255,85,0,.1);outline:none;}' +
      '.m4m-goal.full{max-width:620px;margin:0 auto 34px;padding:20px 22px;border:1px solid rgba(255,85,0,.3);border-radius:8px;background:linear-gradient(180deg,rgba(255,85,0,.07),rgba(13,15,19,.9));}' +
      '.m4m-goal.full .m4m-goal-label{font-size:14px;}' +
      '.m4m-goal.full .m4m-goal-amt{font-size:20px;}' +
      '.m4m-goal.full .m4m-goal-track{height:16px;border-radius:9px;}' +
      '.m4m-goal.full .m4m-goal-note{font-size:15px;margin-top:12px;text-align:center;}';
    document.head.appendChild(css);
  }

  function money(n) { return '$' + Math.round(n).toLocaleString('en-US'); }

  var pct = GOAL > 0 ? Math.max(0, Math.min(100, (RAISED / GOAL) * 100)) : 0;
  var done = RAISED >= GOAL;
  var label = YEAR + ' Licensing Fund';
  var amt = money(RAISED) + ' <span>of ' + money(GOAL) + '</span>';

  for (var i = 0; i < boxes.length; i++) {
    var box = boxes[i];
    var full = box.classList.contains('full');
    var note = done
      ? 'Goal reached. Thank you for keeping Mind4Metal licensed for ' + YEAR + '!'
      : (full
          ? 'Help keep Mind4Metal Radio licensed for ' + YEAR + '. Licensing pays the artists and labels for the music we play, and every donation goes toward the ' + money(GOAL) + ' goal.'
          : 'Help keep the station licensed for ' + YEAR + '.');
    box.innerHTML =
      '<div class="m4m-goal-top"><span class="m4m-goal-label">' + label + '</span>' +
      '<span class="m4m-goal-amt">' + amt + '</span></div>' +
      '<div class="m4m-goal-track" role="progressbar" aria-label="' + label + '" aria-valuemin="0" aria-valuemax="' + GOAL +
      '" aria-valuenow="' + Math.min(RAISED, GOAL) + '" aria-valuetext="' + money(RAISED) + ' raised of ' + money(GOAL) + '">' +
      '<div class="m4m-goal-fill" style="width:0"></div></div>' +
      '<div class="m4m-goal-note">' + note + '</div>';
    (function (fill) {
      requestAnimationFrame(function () { requestAnimationFrame(function () { fill.style.width = pct + '%'; }); });
    })(box.querySelector('.m4m-goal-fill'));
  }
})();
