<script setup lang="ts">
import { ref } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { searchWords } from '@/api/words'
import { debounce } from '@/composables/useDebounce'

const keyword = ref('')

const { data, isFetching } = useQuery({
  queryKey: ['words', 'search', keyword],
  queryFn: () => searchWords(keyword.value),
  enabled: () => keyword.value.trim().length > 0,
})

const onInput = debounce((v: string) => { keyword.value = v }, 300)
</script>

<template>
  <!-- 页面内容已清空，在此开始编写 -->
  <div></div>
</template>
