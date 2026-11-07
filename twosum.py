def two_sum(nums, target):
    """两数之和：返回和为 target 的两个数的下标（字典一次遍历版本）。"""
    seen = {}  # 值 -> 下标
    for i, num in enumerate(nums):
        complement = target - num
        if complement in seen:
            return [seen[complement], i]
        seen[num] = i
    return None


if __name__ == "__main__":
    nums = [2, 7, 11, 15]
    target = 9
    print("数组:", nums, "目标:", target)
    print("结果:", two_sum(nums, target))  # [0, 1]
