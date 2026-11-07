def quicksort(arr):
    """快速排序（原地版本，升序）。"""
    _quicksort(arr, 0, len(arr) - 1)
    return arr


def _quicksort(arr, low, high):
    if low < high:
        pivot_index = _partition(arr, low, high)
        _quicksort(arr, low, pivot_index - 1)
        _quicksort(arr, pivot_index + 1, high)


def _partition(arr, low, high):
    pivot = arr[high]  # 选最后一个元素作为基准
    i = low - 1        # i 指向小于 pivot 的区域的右边界
    for j in range(low, high):
        if arr[j] <= pivot:
            i += 1
            arr[i], arr[j] = arr[j], arr[i]
    arr[i + 1], arr[high] = arr[high], arr[i + 1]
    return i + 1


if __name__ == "__main__":
    data = [5, 3, 8, 1, 2, 9, 4, 7, 6]
    print("排序前:", data)
    quicksort(data)
    print("排序后:", data)
