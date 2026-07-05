"""
MetaGPT 角色子类（省钱三件套 + fixed_sop 门控）。对应技术清单条目：
  - §1.1 省钱三件套：memory_k（历史记忆条数）/ max_react_loop（单次 run 内 _react 的
    最大反应轮次）/ observe_all_msg_from_buffer（是否吞下全部消息），调小/关闭以降 token。
  - §1.2 fixed_sop：ProductManager / Architect 走 use_fixed_sop=True 的固定流程，
    而不是 RoleZero 的自由探索模式，进一步省 token、结果更可控。

被 engine/production.py 的多智能体混合链 hire 使用（product→architect→code）。
"""
from __future__ import annotations

from metagpt.roles.architect import Architect
from metagpt.roles.product_manager import ProductManager
from metagpt.roles.role import RoleReactMode


class CostSavingProductManager(ProductManager):
    """§1.1 省钱三件套 + §1.2 fixed_sop。

    ProductManager.__init__ 在 use_fixed_sop=True 时已经：
      - set_actions([PrepareDocuments, WritePRD])
      - _watch([UserRequirement, PrepareDocuments])
      - rc.react_mode = BY_ORDER
      - 覆盖 _think 走固定 SOP
    所以这里只需把省钱三件套 + use_fixed_sop 拨到位即可。
    """

    memory_k: int = 30
    # ⚠️ 关键：RoleZero._react 会在**单次** run() 内循环 max_react_loop 次
    # （每次 _observe→_think→_act）。PM 的 fixed_sop _think 恒返回 truthy（todo 常在），
    # 若 max_react_loop 偏大，PM 会在一次 run 里把 WritePRD 连跑 N 遍、生成 N 份 PRD，
    # 打乱 repo 的 changed_files 跟踪，导致下游 WriteDesign 落到「Nothing has changed」
    # 分支、不出真实设计。钉成 1：第 1 个 run 出 PrepareDocuments，PM 自触发（watch
    # PrepareDocuments）的第 2 个 run 恰好出 1 份 WritePRD，随后 PM 无新 watched 消息 →
    # idle。全程精确产出 1 份干净 PRD，交给 architect 出真实设计。
    max_react_loop: int = 1
    observe_all_msg_from_buffer: bool = False
    use_fixed_sop: bool = True


class CostSavingArchitect(Architect):
    """§1.1 省钱三件套 + §1.2 fixed_sop。

    ⚠️8 对称性修复：上游 Architect.__init__ 无条件 set_actions([WriteDesign]) +
    _watch({WritePRD})，但**没有**像 PM 那样设置 rc.react_mode=BY_ORDER，也没有
    fixed_sop 版 _think —— 于是 use_fixed_sop=True 时门控并不真正生效（会落回
    RoleZero 的自由探索 _think）。这里参照 product_manager.py 的写法补齐，使
    use_fixed_sop=True 时真正走一次成型的固定 SOP（Architect 只有 WriteDesign 一个
    动作，BY_ORDER 下一步直出，不做多轮自由反应）。
    """

    memory_k: int = 30
    # Architect 只需 WriteDesign 一步，钉成 1，一次 run 精确产出 1 份设计（同上，避免
    # RoleZero._react 在单次 run 内对同一 PRD 反复重出设计）。
    max_react_loop: int = 1
    observe_all_msg_from_buffer: bool = False
    use_fixed_sop: bool = True

    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        if self.use_fixed_sop:
            # 上游 __init__ 已 set_actions([WriteDesign]) + _watch({WritePRD})，
            # 这里只需把反应模式钉成 BY_ORDER，配合下面的 fixed_sop _think 门控。
            self.rc.react_mode = RoleReactMode.BY_ORDER

    async def _think(self) -> bool:
        """Decide what to do（对齐 PM 的 fixed_sop _think）。

        非 fixed_sop 时交还给 RoleZero 的自由探索；fixed_sop 时把 state 钉到唯一
        动作 WriteDesign（index 0），一次成型，返回是否有 todo。
        """
        if not self.use_fixed_sop:
            return await super()._think()

        self._set_state(0)
        return bool(self.rc.todo)
