import './carCall.css';

/**
 * [送車] GO Phone「電話」→「送車服務」：把自己的車（V12 超跑、V8 油電超跑、買的車）馬上送到玩家附近的路邊。
 *
 * 停車位用每台車原本的找法（_findCurb：先找停車格、再找路邊，北台灣也可以）；找不到就不動車子，照實說停不下。
 * 免費、不限次數。在室內時送到走進來的那個門口。
 */
export const CAR_SERVICE = { name: '送車服務', note: '把我的車送到附近', number: '7878' };

export class CarCall {
  constructor(phone) {
    this.phone = phone;
    this.game = phone.game;
  }

  /** 名下的車：{ name, mark（小地圖上的標記）, car, send(x, z) → 有沒有送到 } */
  cars() {
    const { playerCar, p1Car, garage } = this.game;
    const list = [];
    const add = (owner, name, mark, park) => {
      if (!owner?.car) return;
      list.push({
        name,
        mark,
        car: owner.car,
        send: (x, z) => {
          if (!owner._findCurb(x, z)) return false; // 先確定停得下：respawnNear 找不到位置時會停回原本的地方
          park(x, z);
          return true;
        },
      });
    };
    add(playerCar, 'V12 超跑', '綠色標記', (x, z) => {
      playerCar.respawnNear(x, z);
      playerCar._toast = null; // 手機上已經寫了，不用再跳一次提示
    });
    add(p1Car, 'V8 油電超跑', '橘色標記', (x, z) => p1Car.respawnNear(x, z, false));
    for (const entry of garage?.list() ?? []) {
      list.push({ name: entry.name, mark: '藍色「車」', car: garage.carFor(entry), send: (x, z) => garage.summon(entry, x, z) });
    }
    return list;
  }

  /** 現在不能送車的原因（可以就回傳 null） */
  blocked() {
    const { game } = this;
    if (game.police?.jail?.active) return '你在坐牢，出獄後才能叫車';
    if (game.transit?.pilot?.active || game.mode === 'copilot') return '你在飛機上，下飛機後再叫車';
    if (game.skydive?.active) return '跳傘中不能叫車，落地後再打';
    if (game.transit?.busRide?.riding) return '你在公車上，下車後再叫車';
    if (!game.interiors.active) return null;
    const { variant, door } = game.interiors;
    if (variant === 'flight') return '你在飛機上，下飛機後再叫車';
    if (['train', 'arrive', 'transfer'].includes(variant) || door?.mrt) return '你在捷運站裡，出站後再叫車';
    return null;
  }

  /** 撥通：選要送哪一台 */
  open() {
    const why = this.blocked();
    if (why) {
      this._card('🚗', '現在沒辦法送車', why);
      return;
    }
    const cars = this.cars();
    if (!cars.length) {
      this._card('🚗', '你還沒有車', '到車行買車之後，就可以請我們送過來。');
      return;
    }
    const card = this._card('🚗', '要送哪一台車？', '免費，馬上停到你附近的路邊。');
    const list = document.createElement('div');
    list.className = 'gophone-list carcall-list';
    for (const item of cars) {
      const mine = item.car === this.game.vehicle;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'gophone-row';
      row.disabled = mine;
      row.innerHTML = '<span class="gophone-row-main"><b></b><small></small></span><span class="gophone-row-note"></span>';
      row.querySelector('b').textContent = item.name;
      row.querySelector('small').textContent = mine ? '你正坐在這台車上' : `現在離你 ${this._away(item.car)}`;
      row.querySelector('.gophone-row-note').textContent = mine ? '' : '送過來';
      row.addEventListener('click', () => this._send(item));
      list.append(row);
    }
    card.insertBefore(list, card.lastElementChild);
  }

  _send(item) {
    const why = this.blocked(); // 選單開著的時候情況可能變了
    if (why) {
      this._card('🚗', '現在沒辦法送車', why);
      return;
    }
    const p = this.game._worldPosition();
    if (item.car === this.game.vehicle || !item.send(p.x, p.z)) {
      this._card('🅿️', '附近停不下', `你附近的路邊沒有位置可以停${item.name}，車子留在原地。走到大一點的路旁邊再打一次。`);
      return;
    }
    const where = this.game.interiors.active ? '門口外面' : '你附近';
    this._card('✅', `${item.name}到了`, `停在${where}的路邊，離你 ${this._away(item.car)}（小地圖上的${item.mark}）。`);
    this.game.audio?.chime('success');
  }

  _away(car) {
    const p = this.game._worldPosition();
    const d = Math.hypot(car.position.x - p.x, car.position.z - p.z);
    return d < 1000 ? `${Math.round(d)} 公尺` : `${(d / 1000).toFixed(1)} 公里`;
  }

  /** 蓋在手機畫面上的卡片（和電話的說明用同一個位置，Esc 可以關掉）；最後一個子元素是關閉按鈕 */
  _card(icon, title, text) {
    const el = this.phone.noticeEl;
    el.innerHTML = '<div class="gophone-notice-card carcall"><div class="gophone-notice-icon"></div><h3></h3><p></p><button type="button" class="gophone-btn">掛斷</button></div>';
    const card = el.firstElementChild;
    card.querySelector('.gophone-notice-icon').textContent = icon;
    card.querySelector('h3').textContent = title;
    card.querySelector('p').textContent = text;
    card.lastElementChild.addEventListener('click', () => this.phone._hideNotice());
    el.hidden = false;
    this.game.audio?.chime('toggle');
    return card;
  }
}
