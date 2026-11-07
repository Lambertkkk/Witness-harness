import random


def quicksort(arr):
    """原地快速排序，返回排序后的数组。"""
    _quicksort(arr, 0, len(arr) - 1)
    return arr


def _quicksort(arr, low, high):
    if low >= high:
        return
    pivot = _partition(arr, low, high)
    _quicksort(arr, low, pivot - 1)
    _quicksort(arr, pivot + 1, high)


def _partition(arr, low, high):
    # 随机选一个 pivot，避免最坏 O(n^2)
    idx = random.randint(low, high)
    arr[idx], arr[high] = arr[high], arr[idx]
    pivot = arr[high]

    i = low - 1
    for j in range(low, high):
        if arr[j] <= pivot:
            i += 1
            arr[i], arr[j] = arr[j], arr[i]
    arr[i + 1], arr[high] = arr[high], arr[i + 1]
    return i + 1


if __name__ == "__main__":
    data = [3, 6, 8, 10, 1, 2, 1]
    print(quicksort(data))
